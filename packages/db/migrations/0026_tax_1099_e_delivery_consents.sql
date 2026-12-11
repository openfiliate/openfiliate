-- The partner's consent to get their 1099-NEC electronically, as an append-only history: one row per
-- consent or withdrawal (PUT /portal/api/tax-1099/consent), with the version of the disclosure shown.
-- affiliate_tax_profiles.e_delivery_consent_at / e_delivery_withdrawn_at keep the current state.
-- `applyDataPlaneSchema` creates the same table.
CREATE TABLE IF NOT EXISTS tax_1099_e_delivery_consents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  affiliate_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('consented', 'withdrawn')),
  disclosure_version TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tax_1099_e_delivery_consents_aff ON tax_1099_e_delivery_consents(org_id, affiliate_id, created_at);
