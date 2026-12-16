-- Commission review: NULL/"auto" = no review; "first_sale" = each new customer's first sale waits in the
-- review queue; "all" = every sale waits for the brand's approval. `applyDataPlaneSchema` does the same.
ALTER TABLE programs ADD COLUMN commission_review TEXT;
