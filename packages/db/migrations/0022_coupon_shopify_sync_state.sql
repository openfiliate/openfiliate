-- A partner code's on/off state in the Shopify store its discount lives in (`shopify_discount_shop`).
-- When a code stops being usable here (code paused, partner paused/rejected/banned/left, program paused
-- or archived, code expired) its Shopify discount is deactivated, and activated again when the code is
-- usable again. The discount is never deleted, so past orders keep their reference.
--   shopify_synced_active: state last applied in Shopify (1 on, 0 off); NULL = as created (on).
--   shopify_sync_error / _attempts / _next_at: the last failed attempt and when it is retried.
-- `applyDataPlaneSchema` adds the same columns.
ALTER TABLE coupons ADD COLUMN shopify_synced_active INTEGER;
ALTER TABLE coupons ADD COLUMN shopify_sync_error TEXT;
ALTER TABLE coupons ADD COLUMN shopify_sync_attempts INTEGER;
ALTER TABLE coupons ADD COLUMN shopify_sync_next_at INTEGER;
ALTER TABLE coupons ADD COLUMN shopify_synced_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_coupons_shopify_discount ON coupons(org_id, shopify_discount_shop) WHERE shopify_discount_id IS NOT NULL;
