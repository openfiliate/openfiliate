-- Native Chargebee billing connector (webhooks protected with HTTP basic auth).
PRAGMA defer_foreign_keys = ON;
CREATE TABLE IF NOT EXISTS billing_connectors_v5 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'revenuecat', 'adapty', 'apple_app_store', 'google_play', 'shopify', 'woocommerce', 'paddle', 'lemonsqueezy', 'polar', 'chargebee', 'custom')),
  inbound_webhook_token TEXT NOT NULL UNIQUE,
  credentials_enc TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'error')),
  last_event_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, provider)
);
INSERT OR IGNORE INTO billing_connectors_v5 SELECT * FROM billing_connectors;
DROP TABLE billing_connectors;
ALTER TABLE billing_connectors_v5 RENAME TO billing_connectors;
PRAGMA defer_foreign_keys = OFF;
-- 1 = the program forbids paid social ads; clicks from them send the order to review (never auto-rejected).
ALTER TABLE program_guardrails ADD COLUMN prohibit_paid_social_ads INTEGER;
