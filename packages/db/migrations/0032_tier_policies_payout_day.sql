-- Per-tier overrides of the program commission policies (NULL = use the program's setting;
-- first_purchase_window_days 0 = no limit for this tier). `applyDataPlaneSchema` does the same.
ALTER TABLE affiliate_groups ADD COLUMN one_time_purchase_policy TEXT;
ALTER TABLE affiliate_groups ADD COLUMN first_purchase_window_days INTEGER;
ALTER TABLE affiliate_groups ADD COLUMN refund_clawback_policy TEXT;
ALTER TABLE affiliate_groups ADD COLUMN refund_clawback_days INTEGER;
-- Monthly payouts run on this day of the month (1-28; NULL = the 1st).
ALTER TABLE payout_rail_configs ADD COLUMN schedule_day_of_month INTEGER;
