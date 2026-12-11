-- The Shopify store (myshopify domain) a coupon's `shopify_discount_id` was created in. A partner code
-- counts as present in Shopify only for that store, so connecting another store (or reinstalling on a
-- new one) creates the codes there too. NULL on rows synced before this column existed.
-- `applyDataPlaneSchema` adds the same column.
ALTER TABLE coupons ADD COLUMN shopify_discount_shop TEXT;
