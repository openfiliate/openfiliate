CREATE TABLE IF NOT EXISTS creator_campaigns (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'tiktok' CHECK (platform IN ('tiktok', 'youtube', 'instagram', 'x', 'newsletter', 'podcast', 'blog', 'any')),
  brief_markdown TEXT NOT NULL DEFAULT '',
  deliverables_required TEXT NOT NULL DEFAULT '1 dedicated video or post with coupon code & link',
  flat_bounty_minor INTEGER NOT NULL DEFAULT 0,
  bonus_rate_bps INTEGER NOT NULL DEFAULT 0,
  max_creators INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),
  deadline_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_creator_campaigns_prog ON creator_campaigns(org_id, program_id, status);

CREATE TABLE IF NOT EXISTS creator_deliverables (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES creator_campaigns(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  platform TEXT NOT NULL DEFAULT 'tiktok',
  content_url TEXT NOT NULL,
  caption_notes TEXT DEFAULT '',
  reported_views INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'revision_requested', 'rejected')),
  reviewer_note TEXT,
  bounty_amount_minor INTEGER NOT NULL DEFAULT 0,
  bounty_commission_id TEXT,
  submitted_at INTEGER NOT NULL,
  reviewed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_creator_deliverables_prog ON creator_deliverables(org_id, program_id, status, submitted_at DESC);

CREATE TABLE IF NOT EXISTS payout_requests (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  currency TEXT NOT NULL DEFAULT 'USD',
  requested_amount_minor INTEGER NOT NULL,
  payout_rail TEXT NOT NULL DEFAULT 'stripe_connect',
  destination_summary TEXT,
  tax_verified_snapshot INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'locked_in_batch', 'settled', 'held_missing_tax', 'failed_unlocked', 'rejected')),
  batch_id TEXT,
  payout_item_id TEXT,
  external_transfer_id TEXT,
  invoice_number TEXT NOT NULL,
  note TEXT,
  requested_at INTEGER NOT NULL,
  processed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_payout_requests_prog ON payout_requests(org_id, program_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_payout_requests_aff ON payout_requests(affiliate_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS payout_rail_configs (
  program_id TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'cloud_auto_payout' CHECK (execution_mode IN ('cloud_auto_payout', 'self_managed_api', 'manual_export')),
  schedule_frequency TEXT NOT NULL DEFAULT 'monthly_1st' CHECK (schedule_frequency IN ('manual', 'weekly', 'monthly_1st', 'instant_on_request')),
  require_verified_tax_form INTEGER NOT NULL DEFAULT 1,
  auto_settle_threshold_minor INTEGER NOT NULL DEFAULT 5000,
  stripe_secret_key_enc TEXT,
  wise_api_token_enc TEXT,
  wise_profile_id TEXT,
  paypal_client_id TEXT,
  paypal_client_secret_enc TEXT,
  paypal_sandbox INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS affiliate_tax_profiles (
  affiliate_id TEXT PRIMARY KEY REFERENCES affiliates(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'individual' CHECK (entity_type IN ('individual', 'corporation', 'llc', 'partnership')),
  country_code TEXT NOT NULL DEFAULT 'US',
  tax_form_type TEXT NOT NULL CHECK (tax_form_type IN ('W9', 'W8BEN', 'W8BENE')),
  tin_last4 TEXT NOT NULL,
  address_line TEXT DEFAULT '',
  electronic_signature TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'verified' CHECK (status IN ('unsubmitted', 'pending_review', 'verified', 'rejected')),
  signed_at INTEGER NOT NULL,
  verified_at INTEGER
);
