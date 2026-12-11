-- Imports from another affiliate platform's API (POST /v1/imports): the job (its read-only key is
-- kept encrypted only while the job runs, then set to NULL), the source id -> our id map that makes
-- re-running an import idempotent, and imported commission history (never posted to the ledger, so
-- payout runs never pay it again). `applyDataPlaneSchema` creates the same tables.
CREATE TABLE IF NOT EXISTS platform_import_jobs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live',
  source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  options_json TEXT NOT NULL DEFAULT '{}',
  api_key_enc TEXT,
  phase TEXT NOT NULL DEFAULT 'partners',
  cursor TEXT,
  counts_json TEXT NOT NULL DEFAULT '{}',
  errors_json TEXT NOT NULL DEFAULT '[]',
  error_count INTEGER NOT NULL DEFAULT 0,
  failure_reason TEXT,
  lease_until INTEGER,
  next_run_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_by_actor_type TEXT,
  created_by_actor_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_platform_import_jobs_org ON platform_import_jobs(org_id, program_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_platform_import_jobs_due ON platform_import_jobs(status, next_run_at);

CREATE TABLE IF NOT EXISTS platform_import_records (
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live',
  source TEXT NOT NULL,
  entity TEXT NOT NULL CHECK (entity IN ('partner', 'customer', 'link', 'coupon')),
  source_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  parent_source_id TEXT,
  value TEXT,
  import_id TEXT NOT NULL,
  created_local INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, program_id, env_mode, source, entity, source_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_import_records_job ON platform_import_records(org_id, import_id, entity);
CREATE INDEX IF NOT EXISTS idx_platform_import_records_parent ON platform_import_records(org_id, program_id, env_mode, source, entity, parent_source_id);

CREATE TABLE IF NOT EXISTS imported_commissions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live',
  import_id TEXT NOT NULL,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  affiliate_id TEXT NOT NULL,
  customer_id TEXT,
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'paid', 'voided')),
  source_status TEXT,
  payout_excluded INTEGER NOT NULL DEFAULT 1,
  payable_commission_id TEXT,
  earned_at INTEGER,
  paid_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, env_mode, source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_imported_commissions_aff ON imported_commissions(org_id, program_id, env_mode, affiliate_id);
