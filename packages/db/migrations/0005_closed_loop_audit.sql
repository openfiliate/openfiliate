-- 0005_closed_loop_audit.sql
-- Closed-loop audit fixes: env_mode ledger isolation, refund idempotency, churn re-attribution,
-- fraud attribution detachment, recurring calendar-month milestone awards, and campaign slot approvals.

ALTER TABLE programs ADD COLUMN allow_reattribution_after_churn_days INTEGER;
ALTER TABLE affiliates ADD COLUMN preferred_locale TEXT DEFAULT 'en';
ALTER TABLE affiliates ADD COLUMN preferred_coupon_code TEXT;
ALTER TABLE program_guardrails ADD COLUMN default_locale TEXT NOT NULL DEFAULT 'en';
ALTER TABLE program_guardrails ADD COLUMN i18n_overrides_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE customers ADD COLUMN sub2 TEXT;
ALTER TABLE customers ADD COLUMN sub3 TEXT;
ALTER TABLE customers ADD COLUMN sub4 TEXT;
ALTER TABLE customers ADD COLUMN sub5 TEXT;
ALTER TABLE customers ADD COLUMN churned_at INTEGER;
ALTER TABLE customers ADD COLUMN attribution_blocked INTEGER NOT NULL DEFAULT 0;

ALTER TABLE affiliate_balances_projection ADD COLUMN env_mode TEXT NOT NULL DEFAULT 'live';
ALTER TABLE ledger_entries_projection ADD COLUMN env_mode TEXT NOT NULL DEFAULT 'live';
ALTER TABLE payout_batches ADD COLUMN env_mode TEXT NOT NULL DEFAULT 'live';

ALTER TABLE creator_campaigns ADD COLUMN requires_approval INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payout_provider_webhooks ADD COLUMN stripe_webhook_secret_enc TEXT;
ALTER TABLE payout_provider_webhooks ADD COLUMN wise_webhook_secret_enc TEXT;
ALTER TABLE payout_provider_webhooks ADD COLUMN paypal_webhook_secret_enc TEXT;

CREATE TABLE IF NOT EXISTS refund_events (
  idempotency_key TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  conversion_id TEXT NOT NULL,
  refund_amount_minor INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refund_events_conv ON refund_events(org_id, conversion_id);

CREATE TABLE IF NOT EXISTS creator_campaign_applications (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES creator_campaigns(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  pitch_note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'approved', 'rejected')),
  reviewer_note TEXT,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  UNIQUE (campaign_id, affiliate_id)
);

-- Rebuild milestone_bonus_awards so UNIQUE(bonus_id, affiliate_id, award_period_key) replaces legacy UNIQUE(bonus_id, affiliate_id)
PRAGMA defer_foreign_keys = ON;
CREATE TABLE IF NOT EXISTS milestone_bonus_awards_v2 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  bonus_id TEXT NOT NULL REFERENCES milestone_bonuses(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  commission_id TEXT NOT NULL REFERENCES commissions(id),
  award_period_key TEXT NOT NULL DEFAULT 'lifetime',
  awarded_at INTEGER NOT NULL,
  UNIQUE (bonus_id, affiliate_id, award_period_key)
);
INSERT OR IGNORE INTO milestone_bonus_awards_v2 (
  id, org_id, program_id, bonus_id, affiliate_id, commission_id, award_period_key, awarded_at
) SELECT
  id, org_id, program_id, bonus_id, affiliate_id, commission_id, COALESCE(award_period_key, 'lifetime'), awarded_at
FROM milestone_bonus_awards;
DROP TABLE milestone_bonus_awards;
ALTER TABLE milestone_bonus_awards_v2 RENAME TO milestone_bonus_awards;

-- Rebuild fraud_flags to include 'voided_refunded' resolution
CREATE TABLE IF NOT EXISTS fraud_flags_v2 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  conversion_id TEXT REFERENCES conversions(id) ON DELETE CASCADE,
  coupon_id TEXT REFERENCES coupons(id) ON DELETE SET NULL,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  rule_code TEXT NOT NULL,
  risk_points INTEGER NOT NULL,
  evidence_json TEXT NOT NULL,
  resolution TEXT NOT NULL DEFAULT 'open' CHECK (resolution IN ('open', 'approved_legit', 'confirmed_fraud', 'auto_rejected', 'voided_refunded')),
  resolved_by_user_id TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO fraud_flags_v2 SELECT * FROM fraud_flags;
DROP TABLE fraud_flags;
ALTER TABLE fraud_flags_v2 RENAME TO fraud_flags;
CREATE INDEX IF NOT EXISTS idx_fraud_flags_queue ON fraud_flags(org_id, program_id, env_mode, resolution, created_at DESC);
PRAGMA defer_foreign_keys = OFF;
