-- 1099-NEC e-filing through an e-file provider (POST /v1/programs/{id}/tax-1099/file).
--   tax_payer_profiles: the program's payer (filer) details; the EIN is AES-GCM encrypted (ein_enc),
--     only its last 4 digits are ever shown.
--   tax_1099_recipient_edits: the brand's corrections to a partner's form before filing (never the TIN).
--   tax_1099_filings: one row per form sent (originals and corrections) with its provider status;
--     idempotency_key is deterministic, so a repeated request never files the same form twice.
--   affiliate_tax_profiles.e_delivery_consent_at / e_delivery_withdrawn_at: the partner's consent to
--     receive the form electronically.
-- `applyDataPlaneSchema` creates the same tables and columns.
CREATE TABLE IF NOT EXISTS tax_payer_profiles (
  program_id TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  legal_name TEXT NOT NULL,
  ein_enc TEXT,
  ein_last4 TEXT,
  address1 TEXT NOT NULL DEFAULT '',
  address2 TEXT,
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  zip TEXT NOT NULL DEFAULT '',
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  provider_business_id TEXT,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_1099_recipient_edits (
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  tax_year INTEGER NOT NULL,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  legal_name TEXT,
  tin_type TEXT CHECK (tin_type IS NULL OR tin_type IN ('SSN', 'EIN')),
  address1 TEXT,
  address2 TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  box1_override_minor INTEGER,
  excluded INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (program_id, tax_year, affiliate_id)
);

CREATE TABLE IF NOT EXISTS tax_1099_filings (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  tax_year INTEGER NOT NULL,
  affiliate_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  provider TEXT NOT NULL,
  provider_mode TEXT NOT NULL CHECK (provider_mode IN ('sandbox', 'live')),
  kind TEXT NOT NULL DEFAULT 'original' CHECK (kind IN ('original', 'correction')),
  correction_type TEXT,
  previous_filing_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  submission_id TEXT,
  record_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'created', 'transmitted', 'sent_to_agency', 'accepted', 'accepted_with_errors', 'rejected', 'failed')),
  status_detail TEXT,
  box1_minor INTEGER NOT NULL DEFAULT 0,
  box4_minor INTEGER NOT NULL DEFAULT 0,
  recipient_name TEXT NOT NULL,
  tin_type TEXT NOT NULL,
  tin_last4 TEXT NOT NULL,
  address_json TEXT NOT NULL DEFAULT '{}',
  distribution TEXT NOT NULL DEFAULT 'postal' CHECK (distribution IN ('online', 'postal')),
  attested_by TEXT NOT NULL,
  attestation_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  transmitted_at INTEGER,
  status_checked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tax_1099_filings_prog_year ON tax_1099_filings(org_id, program_id, tax_year, affiliate_id);
CREATE INDEX IF NOT EXISTS idx_tax_1099_filings_aff ON tax_1099_filings(affiliate_id, tax_year);

ALTER TABLE affiliate_tax_profiles ADD COLUMN e_delivery_consent_at INTEGER;
ALTER TABLE affiliate_tax_profiles ADD COLUMN e_delivery_withdrawn_at INTEGER;
