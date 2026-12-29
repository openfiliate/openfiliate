-- When repeated failures paused a webhook endpoint (events are kept for it for 7 days from then),
-- and an index for the retry sweep.
ALTER TABLE webhook_endpoints ADD COLUMN paused_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries(next_retry_at) WHERE next_retry_at IS NOT NULL;
