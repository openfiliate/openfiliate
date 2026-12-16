-- Conversion paths: clicks know their customer, the click before them in the same browser, campaign
-- tags and a coarse device; conversions know the click they were credited to; customer_events holds
-- sign-ups, codes entered, trials, churn and brand milestones. `applyDataPlaneSchema` makes the same changes.
ALTER TABLE attributed_clicks ADD COLUMN customer_id TEXT;
ALTER TABLE attributed_clicks ADD COLUMN previous_click_id TEXT;
ALTER TABLE attributed_clicks ADD COLUMN utm_source TEXT;
ALTER TABLE attributed_clicks ADD COLUMN utm_medium TEXT;
ALTER TABLE attributed_clicks ADD COLUMN utm_campaign TEXT;
ALTER TABLE attributed_clicks ADD COLUMN utm_content TEXT;
ALTER TABLE attributed_clicks ADD COLUMN utm_term TEXT;
ALTER TABLE attributed_clicks ADD COLUMN device_type TEXT;
ALTER TABLE attributed_clicks ADD COLUMN device_os TEXT;
ALTER TABLE conversions ADD COLUMN click_id TEXT;
CREATE INDEX IF NOT EXISTS idx_clicks_customer ON attributed_clicks(org_id, customer_id, clicked_at) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_clicks_previous ON attributed_clicks(previous_click_id) WHERE previous_click_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS customer_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
  customer_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('signup', 'coupon', 'trial_started', 'churned', 'event')),
  event_name TEXT,
  affiliate_id TEXT,
  click_id TEXT,
  coupon_id TEXT,
  source TEXT NOT NULL DEFAULT 'server' CHECK (source IN ('browser', 'server', 'connector')),
  properties_json TEXT,
  dedupe_key TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_events_dedupe ON customer_events(org_id, env_mode, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_customer_events_customer ON customer_events(org_id, customer_id, occurred_at);
