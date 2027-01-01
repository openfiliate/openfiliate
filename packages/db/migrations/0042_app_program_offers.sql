-- In-app offers of a program, shown for every partner's code that has none of its own.
-- `applyDataPlaneSchema` makes the same change.
ALTER TABLE programs ADD COLUMN mobile_offering_key TEXT;
ALTER TABLE programs ADD COLUMN apple_offer_identifier TEXT;
ALTER TABLE programs ADD COLUMN google_play_offer_id TEXT;

-- The buyer of an app sale without a partner, for an hour: their code may arrive after the sale.
ALTER TABLE billing_events ADD COLUMN waiting_customer_id TEXT;
CREATE INDEX IF NOT EXISTS idx_billing_events_waiting ON billing_events(org_id, env_mode, waiting_customer_id) WHERE waiting_customer_id IS NOT NULL;
