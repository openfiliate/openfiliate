-- 0001_data_plane_core.sql
-- Shared 100% between OpenFiliate OSS (Single-Tenant D1) and OpenFiliate Cloud (Cell D1).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS programs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT 'org_default',
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  currency TEXT NOT NULL DEFAULT 'USD',
  primary_landing_url TEXT NOT NULL,
  ios_app_store_url TEXT,
  android_play_store_url TEXT,
  cookie_window_days INTEGER NOT NULL DEFAULT 30,
  hold_window_days INTEGER NOT NULL DEFAULT 30,
  min_payout_minor INTEGER NOT NULL DEFAULT 5000,
  auto_approve_affiliates INTEGER NOT NULL DEFAULT 1,
  attribution_model TEXT NOT NULL DEFAULT 'last_touch' CHECK (attribution_model IN ('last_touch', 'first_touch')),
  coupon_vs_click_priority TEXT NOT NULL DEFAULT 'coupon_wins' CHECK (coupon_vs_click_priority IN ('coupon_wins', 'click_wins', 'split_50_50')),
  commission_basis TEXT NOT NULL DEFAULT 'net_proceeds' CHECK (commission_basis IN ('net_proceeds', 'net_excl_tax', 'gross')),
  allow_house_promo_stacking INTEGER NOT NULL DEFAULT 1,
  mlm_enabled INTEGER NOT NULL DEFAULT 0,
  mlm_tier2_mode TEXT CHECK (mlm_tier2_mode IN ('revenue_bps', 'commission_share_bps')),
  mlm_tier2_rate_bps INTEGER DEFAULT 0,
  auto_coupon_template TEXT,
  branding_json TEXT NOT NULL DEFAULT '{}',
  terms_version INTEGER NOT NULL DEFAULT 1,
  terms_markdown TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_programs_org ON programs(org_id, status);

CREATE TABLE IF NOT EXISTS affiliate_groups (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  auto_upgrade_min_conversions INTEGER,
  auto_upgrade_min_revenue_minor INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_groups_program ON affiliate_groups(org_id, program_id);

CREATE TABLE IF NOT EXISTS commission_rules (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('program_default', 'group', 'sku', 'affiliate_override')),
  scope_target_id TEXT,
  priority INTEGER NOT NULL DEFAULT 100,
  calc_type TEXT NOT NULL CHECK (calc_type IN ('percentage', 'flat', 'hybrid')),
  initial_rate_bps INTEGER NOT NULL DEFAULT 2000,
  renewal_rate_bps INTEGER,
  flat_amount_minor INTEGER NOT NULL DEFAULT 0,
  recurrence_mode TEXT NOT NULL DEFAULT 'recurring_lifetime'
    CHECK (recurrence_mode IN ('one_time', 'recurring_capped', 'recurring_lifetime')),
  max_recurring_payments INTEGER,
  max_recurring_days INTEGER,
  max_commission_per_customer_minor INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comm_rules_lookup ON commission_rules(org_id, program_id, active, priority DESC);

CREATE TABLE IF NOT EXISTS milestone_bonuses (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('conversions_count', 'revenue_minor')),
  threshold_value INTEGER NOT NULL,
  window_type TEXT NOT NULL CHECK (window_type IN ('first_n_days', 'calendar_month', 'lifetime')),
  window_days INTEGER,
  bonus_amount_minor INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS affiliates (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
  creator_passport_id TEXT,
  group_id TEXT REFERENCES affiliate_groups(id) ON DELETE SET NULL,
  parent_affiliate_id TEXT REFERENCES affiliates(id) ON DELETE SET NULL,
  referral_handle TEXT NOT NULL,
  external_legacy_id TEXT,
  email TEXT NOT NULL,
  normalized_email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'paused', 'rejected', 'banned_fraud')),
  application_answers_json TEXT DEFAULT '{}',
  payout_method_type TEXT CHECK (payout_method_type IN ('stripe_connect', 'wise', 'paypal', 'wire', 'manual')),
  payout_details_encrypted TEXT,
  last_portal_ip_subnet TEXT,
  accepted_terms_version INTEGER NOT NULL DEFAULT 1,
  gdpr_redacted_at INTEGER,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  UNIQUE (org_id, program_id, env_mode, referral_handle),
  UNIQUE (org_id, program_id, env_mode, email)
);
CREATE INDEX IF NOT EXISTS idx_affiliates_program_status ON affiliates(org_id, program_id, env_mode, status);
CREATE INDEX IF NOT EXISTS idx_affiliates_parent ON affiliates(org_id, parent_affiliate_id) WHERE parent_affiliate_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_affiliates_norm_email ON affiliates(org_id, program_id, normalized_email);
CREATE INDEX IF NOT EXISTS idx_affiliates_legacy ON affiliates(org_id, program_id, external_legacy_id) WHERE external_legacy_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS referral_links (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  short_slug TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  link_mode TEXT NOT NULL DEFAULT 'direct' CHECK (link_mode IN ('direct', 'web_to_app_bridge')),
  default_sub1 TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, short_slug)
);

CREATE TABLE IF NOT EXISTS coupons (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'rotated_leaked', 'expired')),
  buyer_discount_label TEXT,
  commission_override_bps INTEGER,
  max_redemptions INTEGER,
  redeemed_count INTEGER NOT NULL DEFAULT 0,
  new_customers_only INTEGER NOT NULL DEFAULT 1,
  stripe_promotion_code_id TEXT,
  shopify_discount_id TEXT,
  apple_offer_identifier TEXT,
  google_play_offer_id TEXT,
  mobile_offering_key TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, env_mode, code)
);
CREATE INDEX IF NOT EXISTS idx_coupons_affiliate ON coupons(org_id, affiliate_id);
CREATE INDEX IF NOT EXISTS idx_coupons_stripe_promo ON coupons(org_id, stripe_promotion_code_id) WHERE stripe_promotion_code_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_coupons_apple_offer ON coupons(org_id, program_id, apple_offer_identifier) WHERE apple_offer_identifier IS NOT NULL;

CREATE TABLE IF NOT EXISTS attributed_clicks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  affiliate_id TEXT NOT NULL,
  link_id TEXT,
  sub1 TEXT, sub2 TEXT, sub3 TEXT, sub4 TEXT, sub5 TEXT,
  landing_url TEXT,
  referrer_domain TEXT,
  country_code TEXT,
  ip_subnet_hash TEXT,
  clicked_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clicks_expiry_cleanup ON attributed_clicks(expires_at);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live',
  external_id TEXT NOT NULL,
  stripe_customer_id TEXT,
  apple_original_transaction_id TEXT,
  apple_app_account_token TEXT,
  google_purchase_token_hash TEXT,
  normalized_email_hash TEXT,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  attribution_method TEXT NOT NULL
    CHECK (attribution_method IN ('link_click', 'web_coupon', 'mobile_coupon', 'apple_offer_code', 'manual_api')),
  click_id TEXT,
  coupon_id TEXT REFERENCES coupons(id),
  sub1 TEXT,
  subscription_status TEXT NOT NULL DEFAULT 'lead'
    CHECK (subscription_status IN ('lead', 'trialing', 'active', 'past_due', 'canceled', 'refunded')),
  paid_invoice_count INTEGER NOT NULL DEFAULT 0,
  total_net_revenue_minor INTEGER NOT NULL DEFAULT 0,
  total_commission_minor INTEGER NOT NULL DEFAULT 0,
  trial_started_at INTEGER,
  first_paid_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, env_mode, external_id)
);
CREATE INDEX IF NOT EXISTS idx_customers_affiliate ON customers(org_id, affiliate_id, subscription_status);
CREATE INDEX IF NOT EXISTS idx_customers_stripe ON customers(org_id, program_id, stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_apple_tx ON customers(org_id, program_id, apple_original_transaction_id) WHERE apple_original_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_apple_token ON customers(org_id, program_id, apple_app_account_token) WHERE apple_app_account_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS conversions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id),
  env_mode TEXT NOT NULL DEFAULT 'live',
  external_event_id TEXT NOT NULL,
  external_order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  coupon_id TEXT REFERENCES coupons(id),
  channel TEXT NOT NULL CHECK (channel IN ('web', 'ios', 'android', 'api')),
  event_kind TEXT NOT NULL CHECK (event_kind IN ('initial', 'renewal', 'one_time', 'upgrade', 'downgrade')),
  sku_code TEXT,
  original_currency TEXT NOT NULL,
  original_gross_minor INTEGER NOT NULL,
  base_currency TEXT NOT NULL,
  fx_rate_micros INTEGER NOT NULL DEFAULT 1000000,
  gross_amount_minor INTEGER NOT NULL,
  tax_amount_minor INTEGER NOT NULL DEFAULT 0,
  store_fee_amount_minor INTEGER NOT NULL DEFAULT 0,
  net_basis_amount_minor INTEGER NOT NULL,
  refunded_amount_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'flagged_hold', 'approved', 'partially_refunded', 'voided', 'clawed_back', 'rejected')),
  risk_score INTEGER NOT NULL DEFAULT 0,
  risk_reasons_json TEXT DEFAULT '[]',
  matures_at INTEGER NOT NULL,
  approved_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, env_mode, external_event_id)
);
CREATE INDEX IF NOT EXISTS idx_conversions_maturation ON conversions(org_id, program_id, env_mode, status, matures_at);
CREATE INDEX IF NOT EXISTS idx_conversions_affiliate ON conversions(org_id, affiliate_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversions_order ON conversions(org_id, program_id, external_order_id);

CREATE TABLE IF NOT EXISTS commissions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  conversion_id TEXT REFERENCES conversions(id),
  bonus_id TEXT REFERENCES milestone_bonuses(id),
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  commission_tier INTEGER NOT NULL DEFAULT 1 CHECK (commission_tier IN (1, 2)),
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  original_amount_minor INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'flagged_hold', 'approved', 'locked_in_batch', 'paid', 'voided', 'clawed_back')),
  payout_item_id TEXT,
  ledger_tx_id TEXT NOT NULL,
  matures_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_commissions_payable ON commissions(org_id, program_id, env_mode, affiliate_id, status);
CREATE INDEX IF NOT EXISTS idx_commissions_conv ON commissions(org_id, conversion_id);

CREATE TABLE IF NOT EXISTS affiliate_balances_projection (
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  affiliate_id TEXT NOT NULL PRIMARY KEY,
  currency TEXT NOT NULL,
  pending_minor INTEGER NOT NULL DEFAULT 0,
  payable_minor INTEGER NOT NULL DEFAULT 0,
  locked_minor INTEGER NOT NULL DEFAULT 0,
  lifetime_paid_minor INTEGER NOT NULL DEFAULT 0,
  last_ledger_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_entries_projection (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  tx_seq INTEGER NOT NULL,
  tx_id TEXT NOT NULL,
  tx_type TEXT NOT NULL,
  affiliate_id TEXT,
  account_code TEXT NOT NULL,
  currency TEXT NOT NULL,
  debit_minor INTEGER NOT NULL DEFAULT 0,
  credit_minor INTEGER NOT NULL DEFAULT 0,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  memo TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_proj_affiliate ON ledger_entries_projection(org_id, affiliate_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_proj_program_seq ON ledger_entries_projection(org_id, program_id, tx_seq DESC);

CREATE TABLE IF NOT EXISTS payout_batches (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id),
  currency TEXT NOT NULL,
  execution_mode TEXT NOT NULL CHECK (execution_mode IN ('manual_export', 'cloud_auto_payout', 'self_managed_api')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'awaiting_funding', 'processing', 'completed', 'failed', 'canceled')),
  affiliate_count INTEGER NOT NULL,
  total_amount_minor INTEGER NOT NULL,
  merchant_stripe_invoice_id TEXT,
  export_csv_r2_key TEXT,
  created_by_user_id TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS payout_items (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  batch_id TEXT NOT NULL REFERENCES payout_batches(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  payout_rail TEXT NOT NULL,
  external_transfer_id TEXT,
  invoice_pdf_r2_key TEXT,
  status TEXT NOT NULL DEFAULT 'locked'
    CHECK (status IN ('locked', 'held_missing_tax', 'sent', 'settled', 'failed_unlocked')),
  failure_reason TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);

CREATE TABLE IF NOT EXISTS creative_assets (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('banner_image', 'video_broll', 'swipe_copy', 'story_stamp', 'deep_link')),
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'group_private')),
  allowed_group_ids_json TEXT DEFAULT '[]',
  title TEXT NOT NULL,
  r2_object_key TEXT,
  content_template TEXT,
  dimensions TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT,
  env_mode TEXT NOT NULL DEFAULT 'live',
  url TEXT NOT NULL,
  signing_secret_enc TEXT NOT NULL,
  subscribed_events_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused_failing', 'disabled')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  endpoint_id TEXT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  http_status INTEGER,
  response_snippet TEXT,
  duration_ms INTEGER,
  next_retry_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'retrying', 'failed_permanent')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_endpoint ON webhook_deliveries(org_id, endpoint_id, created_at DESC);

CREATE TABLE IF NOT EXISTS automation_triggers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  filter_expression_json TEXT NOT NULL DEFAULT '{}',
  action_type TEXT NOT NULL CHECK (action_type IN ('send_email', 'provision_coupon', 'fire_webhook', 'move_group', 'slack_notify')),
  action_config_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_connectors (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'revenuecat', 'apple_app_store', 'google_play', 'shopify', 'paddle', 'lemonsqueezy')),
  inbound_webhook_token TEXT NOT NULL UNIQUE,
  credentials_enc TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'error')),
  last_event_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, provider)
);

CREATE TABLE IF NOT EXISTS fraud_flags (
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
  resolution TEXT NOT NULL DEFAULT 'open' CHECK (resolution IN ('open', 'approved_legit', 'confirmed_fraud', 'auto_rejected')),
  resolved_by_user_id TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fraud_flags_queue ON fraud_flags(org_id, program_id, env_mode, resolution, created_at DESC);

CREATE TABLE IF NOT EXISTS partner_announcements (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  target_group_ids_json TEXT DEFAULT '[]',
  title TEXT NOT NULL,
  body_markdown TEXT NOT NULL,
  send_email_copy INTEGER NOT NULL DEFAULT 0,
  published_at INTEGER NOT NULL,
  created_by_user_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS migration_imports (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id),
  source_platform TEXT NOT NULL CHECK (source_platform IN ('tapfiliate', 'rewardful', 'firstpromoter', 'tolt', 'dub', 'csv', 'oss_bundle')),
  r2_source_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('validating', 'running', 'completed', 'failed')),
  stats_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS click_daily_rollups (
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  day_utc TEXT NOT NULL,
  affiliate_id TEXT NOT NULL,
  clicks_total INTEGER NOT NULL DEFAULT 0,
  unique_visitors INTEGER NOT NULL DEFAULT 0,
  bot_filtered INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, program_id, env_mode, day_utc, affiliate_id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('merchant_user', 'api_key', 'system_workflow', 'affiliate')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  diff_json TEXT,
  ip_address TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_org_time ON audit_logs(org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS local_api_keys (
  key_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT 'org_default',
  program_id TEXT,
  label TEXT NOT NULL DEFAULT 'Default Key',
  key_prefix TEXT NOT NULL UNIQUE,
  secret_sha256_hex TEXT,
  key_type TEXT NOT NULL CHECK (key_type IN ('publishable', 'secret')),
  env_mode TEXT NOT NULL CHECK (env_mode IN ('live', 'test')),
  scopes_json TEXT NOT NULL DEFAULT '["*"]',
  revoked_at INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT 'org_default',
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'partner_manager', 'finance', 'developer')),
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS email_deliveries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  template TEXT NOT NULL,
  to_email TEXT NOT NULL,
  from_name TEXT NOT NULL,
  from_address TEXT,
  subject TEXT NOT NULL,
  html_body TEXT NOT NULL,
  text_body TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'cloudflare_email',
  status TEXT NOT NULL DEFAULT 'delivered' CHECK (status IN ('queued', 'delivered', 'failed')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_deliveries_org ON email_deliveries(org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS milestone_bonus_awards (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  bonus_id TEXT NOT NULL REFERENCES milestone_bonuses(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  commission_id TEXT NOT NULL REFERENCES commissions(id),
  awarded_at INTEGER NOT NULL,
  UNIQUE (bonus_id, affiliate_id)
);

