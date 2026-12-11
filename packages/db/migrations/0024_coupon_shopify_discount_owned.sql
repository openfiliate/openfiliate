-- Whether the coupon's Shopify discount (`shopify_discount_id`) is one OpenFiliate created: 1 when it
-- created the discount or confirmed it is its own (tagged `openfiliate` / an OpenFiliate title);
-- NULL on rows recorded before this column, whose ownership is checked in Shopify before any
-- discountCodeActivate / discountCodeDeactivate. A discount of the merchant's own is never recorded.
-- `applyDataPlaneSchema` adds the same column.
ALTER TABLE coupons ADD COLUMN shopify_discount_owned INTEGER;
