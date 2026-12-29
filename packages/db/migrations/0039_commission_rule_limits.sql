-- Commission rules: a different rate after some time, a minimum customer spend, and a limit per partner.
ALTER TABLE commission_rules ADD COLUMN later_rate_bps INTEGER;
ALTER TABLE commission_rules ADD COLUMN later_rate_after_days INTEGER;
ALTER TABLE commission_rules ADD COLUMN min_customer_revenue_minor INTEGER;
ALTER TABLE commission_rules ADD COLUMN max_commission_per_partner_minor INTEGER;
