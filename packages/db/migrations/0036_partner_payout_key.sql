-- Finds partners paid to the same account by a keyed hash (cleared whenever the payout details change),
-- and keeps an imported partner's old tracking id from being taken as someone else's handle.
ALTER TABLE affiliates ADD COLUMN payout_dest_key TEXT;
CREATE TRIGGER IF NOT EXISTS trg_affiliates_payout_key_reset AFTER UPDATE OF payout_details_encrypted ON affiliates WHEN NEW.payout_details_encrypted IS NOT OLD.payout_details_encrypted BEGIN UPDATE affiliates SET payout_dest_key = NULL WHERE id = NEW.id; END;
CREATE INDEX IF NOT EXISTS idx_affiliates_payout_key ON affiliates(payout_dest_key, org_id, program_id) WHERE payout_dest_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_affiliates_payout_key_todo ON affiliates(program_id) WHERE payout_details_encrypted IS NOT NULL AND payout_dest_key IS NULL;
CREATE INDEX IF NOT EXISTS idx_affiliates_legacy_lower ON affiliates(LOWER(external_legacy_id), org_id, program_id) WHERE external_legacy_id IS NOT NULL;
