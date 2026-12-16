-- Program commission policies. `applyDataPlaneSchema` does the same.
-- One-time purchases (credit packs, add-ons, top-ups): NULL/"as_payment" = like any payment,
-- "first_purchase_only" = only as the customer's first payment, "exclude" = never.
ALTER TABLE programs ADD COLUMN one_time_purchase_policy TEXT;
-- Days from referral (customer linked to the partner) to the first payment; NULL = no limit.
ALTER TABLE programs ADD COLUMN first_purchase_window_days INTEGER;
-- Refunds: NULL/"always" = claw back (from future payouts once paid), "until_paid" = only before the
-- commission is paid, "within_days" = only within refund_clawback_days of the sale. Chargebacks always.
ALTER TABLE programs ADD COLUMN refund_clawback_policy TEXT;
ALTER TABLE programs ADD COLUMN refund_clawback_days INTEGER;
