-- When an automation last ran, and what stood in the way (NULL when it worked).
-- `applyDataPlaneSchema` makes the same change.
ALTER TABLE automation_triggers ADD COLUMN last_run_at INTEGER;
ALTER TABLE automation_triggers ADD COLUMN last_problem TEXT;

-- Why a commission was taken back or reduced (refund, chargeback, rejected, partner_removed, bonus_lost,
-- reassigned), and the note a person wrote for the partner.
ALTER TABLE commissions ADD COLUMN reversal_code TEXT;
ALTER TABLE commissions ADD COLUMN reversal_note TEXT;

-- Home's to-do list: payment events that were turned away, and the next commissions to be released.
CREATE INDEX IF NOT EXISTS idx_source_deliveries_lost ON webhook_source_deliveries(org_id, received_at) WHERE outcome IN ('refused', 'not_valid', 'invalid_signature');
CREATE INDEX IF NOT EXISTS idx_billing_events_lost ON billing_events(org_id, env_mode, received_at) WHERE outcome IN ('refused', 'error');
CREATE INDEX IF NOT EXISTS idx_commissions_next_release ON commissions(org_id, program_id, env_mode, matures_at) WHERE status = 'pending';

-- Payout runs the brand pays by hand: the hourly reminder.
CREATE INDEX IF NOT EXISTS idx_payout_batches_draft ON payout_batches(created_at) WHERE status = 'draft';

-- The program an email was about (NULL: the workspace's own, or sent before this was kept).
ALTER TABLE email_deliveries ADD COLUMN program_id TEXT;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_program ON email_deliveries(org_id, program_id, created_at DESC);
