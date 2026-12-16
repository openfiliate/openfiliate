-- Click retention: raw clicks that no customer or sale depends on are deleted after the program's
-- retention (program_guardrails.click_retention_months; the default is in the engine); their count
-- is kept on the link (referral_links.archived_clicks) and in click_daily_rollups.
-- `applyDataPlaneSchema` makes the same changes.
ALTER TABLE referral_links ADD COLUMN archived_clicks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE program_guardrails ADD COLUMN click_retention_months INTEGER;
CREATE INDEX IF NOT EXISTS idx_clicks_clicked_at ON attributed_clicks(clicked_at);
-- The click behind a sale is kept on the sale as attribution evidence, and each customer's path to
-- their first sale is saved, so both outlive the raw clicks.
ALTER TABLE conversions ADD COLUMN click_evidence_json TEXT;
CREATE TABLE IF NOT EXISTS customer_paths (
  customer_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  first_touch_at INTEGER,
  first_sale_at INTEGER NOT NULL,
  touches_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customer_paths_sale ON customer_paths(org_id, env_mode, first_sale_at);
-- Traffic channel of each click (GA4 default channel group order) and the rules version used.
ALTER TABLE attributed_clicks ADD COLUMN channel TEXT;
ALTER TABLE attributed_clicks ADD COLUMN channel_rules_version INTEGER;
