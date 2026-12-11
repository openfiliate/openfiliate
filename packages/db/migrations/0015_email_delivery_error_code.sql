-- Why an email send failed: a short provider code (e.g. resend_401_invalid_api_key,
-- resend_403_domain_not_verified, network_timeout), never message content or recipient data.
-- Feeds the hosted email health check. `applyDataPlaneSchema` adds the same column and index.
ALTER TABLE email_deliveries ADD COLUMN error_code TEXT;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_created ON email_deliveries(created_at);
