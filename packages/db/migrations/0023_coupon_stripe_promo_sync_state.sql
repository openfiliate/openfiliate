-- A partner code's Stripe promotion code follows the code: active exactly while the code is usable here
-- (code active and not expired, partner active, program active), inactive otherwise.
--   stripe_synced_active: state last applied in Stripe (1 active, 0 inactive); NULL = as created (active).
--   stripe_sync_error / _attempts / _next_at: the last failed attempt and when it is retried.
-- `applyDataPlaneSchema` adds the same columns.
ALTER TABLE coupons ADD COLUMN stripe_synced_active INTEGER;
ALTER TABLE coupons ADD COLUMN stripe_sync_error TEXT;
ALTER TABLE coupons ADD COLUMN stripe_sync_attempts INTEGER;
ALTER TABLE coupons ADD COLUMN stripe_sync_next_at INTEGER;
ALTER TABLE coupons ADD COLUMN stripe_synced_at INTEGER;
