-- Allow the provider-agnostic "custom" connector (merchant-signed normalized events,
-- Standard Webhooks HMAC) so attribution works with any payment provider.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE IF NOT EXISTS billing_connectors_v4 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'revenuecat', 'adapty', 'apple_app_store', 'google_play', 'shopify', 'woocommerce', 'paddle', 'lemonsqueezy', 'polar', 'custom')),
  inbound_webhook_token TEXT NOT NULL UNIQUE,
  credentials_enc TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'error')),
  last_event_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, provider)
);
INSERT OR IGNORE INTO billing_connectors_v4 SELECT * FROM billing_connectors;
DROP TABLE billing_connectors;
ALTER TABLE billing_connectors_v4 RENAME TO billing_connectors;
PRAGMA defer_foreign_keys = OFF;
