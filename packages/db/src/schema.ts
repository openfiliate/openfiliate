import { normalizeEmail } from "@openfiliate/core";
import { loadFxRates } from "./fx-rates.js";

export const DATA_PLANE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS programs (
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
    allow_reattribution_after_churn_days INTEGER,
    post_termination_sunset_days INTEGER,
    custom_domain TEXT,
    auto_coupon_template TEXT,
    branding_json TEXT NOT NULL DEFAULT '{}',
    terms_version INTEGER NOT NULL DEFAULT 1,
    terms_markdown TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (org_id, slug)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_programs_org ON programs(org_id, status)`,
  `CREATE TABLE IF NOT EXISTS affiliate_groups (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    auto_upgrade_min_conversions INTEGER,
    auto_upgrade_min_revenue_minor INTEGER,
    hold_window_days INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_groups_program ON affiliate_groups(org_id, program_id)`,
  `CREATE TABLE IF NOT EXISTS commission_rules (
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
    recurrence_mode TEXT NOT NULL DEFAULT 'recurring_lifetime' CHECK (recurrence_mode IN ('one_time', 'recurring_capped', 'recurring_lifetime')),
    max_recurring_payments INTEGER,
    max_recurring_days INTEGER,
    max_commission_per_customer_minor INTEGER,
    country_codes_json TEXT,
    later_rate_bps INTEGER,
    later_rate_after_days INTEGER,
    min_customer_revenue_minor INTEGER,
    max_commission_per_partner_minor INTEGER,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_comm_rules_lookup ON commission_rules(org_id, program_id, active, priority DESC)`,
  `CREATE TABLE IF NOT EXISTS milestone_bonuses (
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
  )`,
  `CREATE TABLE IF NOT EXISTS affiliates (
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
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'rejected', 'banned_fraud')),
    application_answers_json TEXT DEFAULT '{}',
    payout_method_type TEXT CHECK (payout_method_type IN ('stripe_connect', 'wise', 'paypal', 'crypto_usdc', 'ach', 'wire', 'manual', 'stripe_customer_credit')),
    payout_details_encrypted TEXT,
    last_portal_ip_subnet TEXT,
    accepted_terms_version INTEGER NOT NULL DEFAULT 1,
    preferred_locale TEXT DEFAULT 'en',
    preferred_coupon_code TEXT,
    rejection_reason TEXT,
    password_updated_at INTEGER,
    sessions_valid_after INTEGER,
    payout_updated_at INTEGER,
    paused_at INTEGER,
    left_program_at INTEGER,
    is_approved_agency INTEGER NOT NULL DEFAULT 0,
    gdpr_redacted_at INTEGER,
    email_verified_at INTEGER,
    created_at INTEGER NOT NULL,
    approved_at INTEGER,
    UNIQUE (org_id, program_id, env_mode, referral_handle),
    UNIQUE (org_id, program_id, env_mode, email)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_affiliates_norm_email_unique ON affiliates(org_id, program_id, env_mode, normalized_email) WHERE gdpr_redacted_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS referral_links (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    short_slug TEXT NOT NULL,
    destination_url TEXT NOT NULL,
    link_mode TEXT NOT NULL DEFAULT 'direct' CHECK (link_mode IN ('direct', 'web_to_app_bridge', 'safelink')),
    default_sub1 TEXT,
    created_at INTEGER NOT NULL,
    slug_registered_at INTEGER,
    UNIQUE (org_id, short_slug)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_referral_links_slug_created ON referral_links(short_slug, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_referral_links_org_prog_slug ON referral_links(org_id, program_id, short_slug)`,
  `CREATE TABLE IF NOT EXISTS coupons (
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
    is_safelink INTEGER NOT NULL DEFAULT 0,
    parent_coupon_id TEXT,
    stripe_promotion_code_id TEXT,
    shopify_discount_id TEXT,
    shopify_discount_shop TEXT,
    shopify_discount_owned INTEGER,
    shopify_synced_active INTEGER,
    shopify_sync_error TEXT,
    shopify_sync_attempts INTEGER,
    shopify_sync_next_at INTEGER,
    shopify_synced_at INTEGER,
    stripe_synced_active INTEGER,
    stripe_sync_error TEXT,
    stripe_sync_attempts INTEGER,
    stripe_sync_next_at INTEGER,
    stripe_synced_at INTEGER,
    apple_offer_identifier TEXT,
    google_play_offer_id TEXT,
    mobile_offering_key TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (org_id, program_id, env_mode, code)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_coupons_apple_offer ON coupons(org_id, program_id, apple_offer_identifier) WHERE apple_offer_identifier IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_coupons_google_offer ON coupons(org_id, program_id, env_mode, google_play_offer_id) WHERE google_play_offer_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS attributed_clicks (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_clicks_program_aff_time ON attributed_clicks(org_id, program_id, env_mode, affiliate_id, clicked_at DESC)`,
  `CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    env_mode TEXT NOT NULL DEFAULT 'live',
    external_id TEXT NOT NULL,
    stripe_customer_id TEXT,
    apple_original_transaction_id TEXT,
    apple_app_account_token TEXT,
    client_apple_token_uuid TEXT,
    google_purchase_token_hash TEXT,
    google_obfuscated_account_id TEXT,
    normalized_email_hash TEXT,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
    secondary_affiliate_id TEXT REFERENCES affiliates(id),
    attribution_method TEXT NOT NULL CHECK (attribution_method IN ('link_click', 'web_coupon', 'mobile_coupon', 'apple_offer_code', 'manual_api', 'deal_registration')),
    click_id TEXT,
    coupon_id TEXT REFERENCES coupons(id),
    sub1 TEXT,
    sub2 TEXT,
    sub3 TEXT,
    sub4 TEXT,
    sub5 TEXT,
    subscription_status TEXT NOT NULL DEFAULT 'lead' CHECK (subscription_status IN ('lead', 'trialing', 'active', 'past_due', 'canceled', 'refunded')),
    paid_invoice_count INTEGER NOT NULL DEFAULT 0,
    total_net_revenue_minor INTEGER NOT NULL DEFAULT 0,
    total_commission_minor INTEGER NOT NULL DEFAULT 0,
    trial_started_at INTEGER,
    first_paid_at INTEGER,
    churned_at INTEGER,
    attribution_blocked INTEGER NOT NULL DEFAULT 0,
    gdpr_redacted_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (org_id, program_id, env_mode, external_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_customers_apple_tx ON customers(org_id, program_id, apple_original_transaction_id) WHERE apple_original_transaction_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_customers_google_obf ON customers(org_id, program_id, google_obfuscated_account_id) WHERE google_obfuscated_account_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS customer_aliases (
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    external_id TEXT NOT NULL,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, program_id, env_mode, external_id)
  )`,
  `CREATE TABLE IF NOT EXISTS conversions (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id),
    env_mode TEXT NOT NULL DEFAULT 'live',
    external_event_id TEXT NOT NULL,
    external_order_id TEXT NOT NULL,
    alternate_order_id TEXT,
    customer_id TEXT NOT NULL REFERENCES customers(id),
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
    coupon_id TEXT REFERENCES coupons(id),
    channel TEXT NOT NULL CHECK (channel IN ('web', 'ios', 'android', 'api')),
    event_kind TEXT NOT NULL CHECK (event_kind IN ('initial', 'renewal', 'one_time', 'upgrade', 'downgrade', 'lead')),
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
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'flagged_hold', 'approved', 'partially_refunded', 'voided', 'clawed_back', 'rejected')),
    risk_score INTEGER NOT NULL DEFAULT 0,
    risk_reasons_json TEXT DEFAULT '[]',
    matures_at INTEGER NOT NULL,
    approved_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (org_id, program_id, env_mode, external_event_id)
  )`,
  `CREATE TABLE IF NOT EXISTS order_aliases (
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    alias_id TEXT NOT NULL,
    conversion_id TEXT NOT NULL REFERENCES conversions(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, program_id, env_mode, alias_id)
  )`,
  `CREATE TABLE IF NOT EXISTS commissions (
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
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'flagged_hold', 'approved', 'locked_in_batch', 'paid', 'voided', 'clawed_back')),
    payout_item_id TEXT,
    ledger_tx_id TEXT NOT NULL,
    matures_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    reversal_code TEXT,
    reversal_note TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_commissions_payable ON commissions(org_id, program_id, env_mode, affiliate_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_commissions_pending_matures ON commissions(status, matures_at) WHERE status = 'pending'`,
  `CREATE TABLE IF NOT EXISTS affiliate_balances_projection (
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    affiliate_id TEXT NOT NULL,
    currency TEXT NOT NULL,
    pending_minor INTEGER NOT NULL DEFAULT 0,
    payable_minor INTEGER NOT NULL DEFAULT 0,
    locked_minor INTEGER NOT NULL DEFAULT 0,
    lifetime_paid_minor INTEGER NOT NULL DEFAULT 0,
    last_ledger_seq INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (affiliate_id, env_mode)
  )`,
  `CREATE TABLE IF NOT EXISTS ledger_entries_projection (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_proj_affiliate ON ledger_entries_projection(org_id, affiliate_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_proj_program_seq ON ledger_entries_projection(org_id, program_id, tx_seq DESC)`,
  `CREATE TABLE IF NOT EXISTS payout_batches (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id),
    env_mode TEXT NOT NULL DEFAULT 'live',
    currency TEXT NOT NULL,
    execution_mode TEXT NOT NULL CHECK (execution_mode IN ('manual_export', 'cloud_auto_payout', 'self_managed_api')),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'awaiting_funding', 'processing', 'completed', 'failed', 'canceled')),
    affiliate_count INTEGER NOT NULL,
    total_amount_minor INTEGER NOT NULL,
    merchant_stripe_invoice_id TEXT,
    export_csv_r2_key TEXT,
    created_by_user_id TEXT,
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_payout_batches_prog_status ON payout_batches(org_id, program_id, env_mode, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS payout_items (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    batch_id TEXT NOT NULL REFERENCES payout_batches(id) ON DELETE CASCADE,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
    currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL,
    tax_withheld_minor INTEGER NOT NULL DEFAULT 0,
    payout_rail TEXT NOT NULL,
    external_transfer_id TEXT,
    invoice_pdf_r2_key TEXT,
    status TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked', 'held_missing_tax', 'sent', 'settled', 'failed_unlocked')),
    failure_reason TEXT,
    created_at INTEGER NOT NULL,
    settled_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_payout_items_ext_transfer ON payout_items(external_transfer_id) WHERE external_transfer_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS creative_assets (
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
  )`,
  `CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT,
    env_mode TEXT NOT NULL DEFAULT 'live',
    url TEXT NOT NULL,
    signing_secret_enc TEXT NOT NULL,
    previous_signing_secret_enc TEXT,
    previous_secret_expires_at INTEGER,
    signature_format TEXT NOT NULL DEFAULT 'openfiliate_v1',
    subscribed_events_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused_failing', 'disabled')),
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    suspended_at INTEGER,
    paused_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_lookup ON webhook_endpoints(org_id, program_id, env_mode, status)`,
  `CREATE TABLE IF NOT EXISTS webhook_deliveries (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries(next_retry_at) WHERE next_retry_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS automation_triggers (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    event_type TEXT NOT NULL,
    filter_expression_json TEXT NOT NULL DEFAULT '{}',
    action_type TEXT NOT NULL CHECK (action_type IN ('send_email', 'provision_coupon', 'fire_webhook', 'move_group', 'slack_notify')),
    action_config_json TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_run_at INTEGER,
    last_problem TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS billing_connectors (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('stripe', 'revenuecat', 'adapty', 'apple_app_store', 'google_play', 'shopify', 'woocommerce', 'paddle', 'lemonsqueezy', 'polar', 'chargebee', 'custom')),
    inbound_webhook_token TEXT NOT NULL UNIQUE,
    credentials_enc TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'error')),
    last_event_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (org_id, program_id, provider)
  )`,
  // "Any payment provider" webhook sources: a provider without a native integration posts its own
  // webhooks here; each source has its own address, the provider's signature scheme and a field mapping.
  `CREATE TABLE IF NOT EXISTS webhook_sources (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    preset TEXT NOT NULL DEFAULT 'other',
    env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
    inbound_token TEXT NOT NULL UNIQUE,
    secret_enc TEXT NOT NULL DEFAULT '',
    signature_json TEXT NOT NULL DEFAULT '{"kind":"none"}',
    delivery_id_header TEXT,
    mapping_json TEXT,
    status TEXT NOT NULL DEFAULT 'awaiting_sample' CHECK (status IN ('awaiting_sample', 'active', 'paused')),
    last_event_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webhook_sources_program ON webhook_sources(org_id, program_id)`,
  `CREATE TABLE IF NOT EXISTS webhook_source_deliveries (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    source_id TEXT NOT NULL REFERENCES webhook_sources(id) ON DELETE CASCADE,
    received_at INTEGER NOT NULL,
    signature_ok INTEGER NOT NULL DEFAULT 0,
    event_name TEXT,
    outcome TEXT NOT NULL,
    detail TEXT,
    payload_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webhook_source_deliveries ON webhook_source_deliveries(source_id, received_at DESC)`,
  // One row per event a connected billing provider sent, with what became of it (Integrations → Recent events).
  // event_json is kept only while the event can still be credited; rows are deleted after 30 days.
  `CREATE TABLE IF NOT EXISTS billing_events (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    connector_id TEXT NOT NULL,
    env_mode TEXT NOT NULL CHECK (env_mode IN ('live', 'test')),
    provider TEXT NOT NULL,
    kind TEXT NOT NULL,
    external_event_id TEXT NOT NULL,
    external_order_id TEXT,
    outcome TEXT NOT NULL,
    reason TEXT,
    event_json TEXT,
    attempts INTEGER NOT NULL DEFAULT 1,
    received_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_events_event ON billing_events(connector_id, env_mode, kind, external_event_id)`,
  `CREATE INDEX IF NOT EXISTS idx_billing_events_org ON billing_events(org_id, env_mode, received_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_billing_events_received ON billing_events(received_at)`,
  // Two-way messages between a brand and one partner membership. read_at = when the recipient read it.
  `CREATE TABLE IF NOT EXISTS partner_messages (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('brand', 'partner')),
    sender_user_id TEXT,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    read_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_messages_unread ON partner_messages(org_id, program_id, sender, read_at)`,
  // A partner's own server-to-server postback URL (one per partner membership) and its delivery log.
  `CREATE TABLE IF NOT EXISTS partner_postbacks (
    affiliate_id TEXT PRIMARY KEY REFERENCES affiliates(id) ON DELETE CASCADE,
    org_id TEXT NOT NULL,
    url_template TEXT NOT NULL,
    secret_enc TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS partner_postback_deliveries (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL,
    event TEXT NOT NULL,
    conversion_id TEXT,
    url TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL CHECK (status IN ('delivered', 'retrying', 'failed')),
    http_status INTEGER,
    error TEXT,
    next_retry_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_postback_deliveries_aff ON partner_postback_deliveries(affiliate_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_partner_postback_deliveries_retry ON partner_postback_deliveries(status, next_retry_at)`,
  // People a partner invited to help manage their partner account (no payouts, tax or account settings).
  `CREATE TABLE IF NOT EXISTS partner_team_members (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('invited', 'active')),
    invited_at INTEGER NOT NULL,
    accepted_at INTEGER,
    last_seen_at INTEGER,
    UNIQUE (affiliate_id, email)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_team_members_email ON partner_team_members(org_id, email)`,
  // AI-assistant tokens a partner created on a self-hosted portal (POST /portal/api/mcp-token): only a
  // hash of each token's id is kept, so the partner can list and revoke them. A token whose id isn't
  // here (or is revoked) is refused.
  `CREATE TABLE IF NOT EXISTS partner_mcp_tokens (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    token_id_hash TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_mcp_tokens_aff ON partner_mcp_tokens(org_id, affiliate_id, created_at DESC)`,
  // Imports from another affiliate platform's API (POST /v1/imports). The brand's read-only key is
  // kept encrypted only while the job runs and is set to NULL when it completes, fails or is cancelled.
  `CREATE TABLE IF NOT EXISTS platform_import_jobs (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    env_mode TEXT NOT NULL DEFAULT 'live',
    source TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    options_json TEXT NOT NULL DEFAULT '{}',
    api_key_enc TEXT,
    phase TEXT NOT NULL DEFAULT 'partners',
    cursor TEXT,
    counts_json TEXT NOT NULL DEFAULT '{}',
    errors_json TEXT NOT NULL DEFAULT '[]',
    error_count INTEGER NOT NULL DEFAULT 0,
    failure_reason TEXT,
    lease_until INTEGER,
    next_run_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_by_actor_type TEXT,
    created_by_actor_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_platform_import_jobs_org ON platform_import_jobs(org_id, program_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_platform_import_jobs_due ON platform_import_jobs(status, next_run_at)`,
  // Source platform id -> our id for every imported partner and customer, so re-running an import
  // never creates a second copy.
  `CREATE TABLE IF NOT EXISTS platform_import_records (
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    env_mode TEXT NOT NULL DEFAULT 'live',
    source TEXT NOT NULL,
    entity TEXT NOT NULL CHECK (entity IN ('partner', 'customer', 'link', 'coupon')),
    source_id TEXT NOT NULL,
    local_id TEXT NOT NULL,
    parent_source_id TEXT,
    value TEXT,
    import_id TEXT NOT NULL,
    created_local INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, program_id, env_mode, source, entity, source_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_platform_import_records_job ON platform_import_records(org_id, import_id, entity)`,
  `CREATE INDEX IF NOT EXISTS idx_platform_import_records_parent ON platform_import_records(org_id, program_id, env_mode, source, entity, parent_source_id)`,
  // Commission history imported from another platform. These rows never post to the ledger, so a
  // payout run (which pays ledger balances) can never pay them again. A brand that chose to make
  // unpaid approved ones payable gets a separate ledger-backed commission (payable_commission_id).
  `CREATE TABLE IF NOT EXISTS imported_commissions (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    env_mode TEXT NOT NULL DEFAULT 'live',
    import_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL,
    customer_id TEXT,
    currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'paid', 'voided')),
    source_status TEXT,
    payout_excluded INTEGER NOT NULL DEFAULT 1,
    payable_commission_id TEXT,
    earned_at INTEGER,
    paid_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (org_id, program_id, env_mode, source, source_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_imported_commissions_aff ON imported_commissions(org_id, program_id, env_mode, affiliate_id)`,
  // Which getting-started email each partner already got (each is sent at most once).
  // Time-boxed partner contests with prizes (standings are computed from sales in the window).
  `CREATE TABLE IF NOT EXISTS partner_contests (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    metric TEXT NOT NULL CHECK (metric IN ('sales', 'revenue', 'commission')),
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    prizes_json TEXT NOT NULL DEFAULT '[]',
    show_names INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_contests_program ON partner_contests(org_id, program_id, ends_at)`,
  // Fixed recurring payments to a partner (each instalment is a manual commission in the ledger).
  `CREATE TABLE IF NOT EXISTS partner_retainers (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL,
    interval_months INTEGER NOT NULL DEFAULT 1,
    total_payments INTEGER NOT NULL,
    payments_made INTEGER NOT NULL DEFAULT 0,
    next_due_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'ended', 'canceled')),
    memo TEXT NOT NULL,
    created_by TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_retainers_due ON partner_retainers(status, next_due_at)`,
  `CREATE INDEX IF NOT EXISTS idx_partner_retainers_aff ON partner_retainers(affiliate_id, created_at DESC)`,
  // Advisory AI fit score for a pending application (never decides on its own).
  `CREATE TABLE IF NOT EXISTS partner_application_screenings (
    affiliate_id TEXT PRIMARY KEY REFERENCES affiliates(id) ON DELETE CASCADE,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    score INTEGER NOT NULL,
    fit TEXT NOT NULL CHECK (fit IN ('strong', 'possible', 'weak')),
    reason TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // Where long-running housekeeping scans resume (e.g. the raw webhook archive clean-up).
  `CREATE TABLE IF NOT EXISTS maintenance_cursors (
    name TEXT PRIMARY KEY,
    value TEXT,
    updated_at INTEGER NOT NULL
  )`,
  // Paid search ads on the brand's keywords that carry a partner's referral (one row per ad per day).
  `CREATE TABLE IF NOT EXISTS trademark_ad_findings (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL,
    keyword TEXT NOT NULL,
    ad_title TEXT NOT NULL,
    ad_url TEXT NOT NULL,
    displayed_url TEXT,
    found_day TEXT NOT NULL,
    found_at INTEGER NOT NULL,
    UNIQUE (program_id, keyword, ad_url, found_day)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_trademark_findings_program ON trademark_ad_findings(org_id, program_id, found_at DESC)`,
  // Queued search tasks (DataForSEO standard method): posted once a day, collected on later runs.
  `CREATE TABLE IF NOT EXISTS trademark_search_tasks (
    task_id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    keyword TEXT NOT NULL,
    provider TEXT NOT NULL,
    posted_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed', 'expired')),
    collected_at INTEGER,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_trademark_tasks_pending ON trademark_search_tasks(status, posted_at)`,
  `CREATE TABLE IF NOT EXISTS partner_onboarding_emails (
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    step TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (affiliate_id, step)
  )`,
  `CREATE TABLE IF NOT EXISTS fraud_flags (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fraud_flags_queue ON fraud_flags(org_id, program_id, env_mode, resolution, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS partner_announcements (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    target_group_ids_json TEXT DEFAULT '[]',
    title TEXT NOT NULL,
    body_markdown TEXT NOT NULL,
    send_email_copy INTEGER NOT NULL DEFAULT 0,
    published_at INTEGER NOT NULL,
    created_by_user_id TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS migration_imports (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id),
    source_platform TEXT NOT NULL CHECK (source_platform IN ('tapfiliate', 'rewardful', 'firstpromoter', 'tolt', 'dub', 'lemonsqueezy', 'polar', 'stripe', 'partnerstack', 'csv', 'oss_bundle')),
    r2_source_key TEXT,
    status TEXT NOT NULL CHECK (status IN ('validating', 'running', 'completed', 'failed')),
    stats_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS click_daily_rollups (
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    day_utc TEXT NOT NULL,
    affiliate_id TEXT NOT NULL,
    clicks_total INTEGER NOT NULL DEFAULT 0,
    unique_visitors INTEGER NOT NULL DEFAULT 0,
    bot_filtered INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (org_id, program_id, env_mode, day_utc, affiliate_id)
  )`,
  `CREATE TABLE IF NOT EXISTS api_request_logs (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    credential_kind TEXT NOT NULL CHECK (credential_kind IN ('api_key', 'oauth', 'other')),
    actor_id TEXT NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    status INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    user_agent TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_api_request_logs_org_time ON api_request_logs(org_id, env_mode, created_at DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_org_time ON audit_logs(org_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS local_api_keys (
    key_id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org_default',
    program_id TEXT,
    label TEXT NOT NULL DEFAULT 'Default Key',
    key_prefix TEXT NOT NULL UNIQUE,
    secret_sha256_hex TEXT,
    key_type TEXT NOT NULL CHECK (key_type IN ('publishable', 'secret')),
    env_mode TEXT NOT NULL CHECK (env_mode IN ('live', 'test')),
    scopes_json TEXT NOT NULL DEFAULT '["*"]',
    created_by_role TEXT NOT NULL DEFAULT 'owner',
    created_by_user_id TEXT,
    revoked_at INTEGER,
    suspended_at INTEGER,
    last_used_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org_default',
    email TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'partner_manager', 'finance', 'developer', 'viewer')),
    password_updated_at INTEGER,
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS email_deliveries (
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
    created_at INTEGER NOT NULL,
    -- Why a send failed: short provider code only (e.g. resend_401_invalid_api_key), never content or address.
    error_code TEXT,
    -- The program it was about; NULL for the workspace's own emails and for those sent before this was kept.
    program_id TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_email_deliveries_org ON email_deliveries(org_id, created_at DESC)`,
  // Platform-wide email health check (all workspaces, last hour / day).
  `CREATE INDEX IF NOT EXISTS idx_email_deliveries_created ON email_deliveries(created_at)`,
  // Opt-outs made from the signed unsubscribe link in an email (proof the person reads that mailbox):
  // per workspace, lowercased address and email category. Always honoured, whatever memberships exist.
  `CREATE TABLE IF NOT EXISTS email_optouts (
    org_id TEXT NOT NULL,
    email TEXT NOT NULL,
    category TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, email, category)
  )`,
  // The same for one program only (opted_out 1), or the partner's exception to the workspace-wide
  // opt-out above for that program (0). The program's row wins. See api-engine/src/email-optouts.ts.
  `CREATE TABLE IF NOT EXISTS email_program_optouts (
    org_id TEXT NOT NULL,
    email TEXT NOT NULL,
    category TEXT NOT NULL,
    program_id TEXT NOT NULL,
    opted_out INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, email, category, program_id)
  )`,
  `CREATE TABLE IF NOT EXISTS milestone_bonus_awards (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    bonus_id TEXT NOT NULL REFERENCES milestone_bonuses(id) ON DELETE CASCADE,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    commission_id TEXT NOT NULL REFERENCES commissions(id),
    award_period_key TEXT NOT NULL DEFAULT 'lifetime',
    awarded_at INTEGER NOT NULL,
    UNIQUE (bonus_id, affiliate_id, award_period_key)
  )`,
  `CREATE TABLE IF NOT EXISTS ba_user (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    email_verified INTEGER NOT NULL DEFAULT 0,
    image TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ba_session (
    id TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    ip_address TEXT,
    user_agent TEXT,
    user_id TEXT NOT NULL REFERENCES ba_user(id) ON DELETE CASCADE,
    active_organization_id TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ba_session_user ON ba_session(user_id)`,
  // Brand (merchant) user two-factor sign-in, keyed by lower-cased email (see @openfiliate/auth brand-security).
  `CREATE TABLE IF NOT EXISTS brand_two_factor (
    email TEXT PRIMARY KEY,
    secret_enc TEXT,
    pending_secret_enc TEXT,
    enabled_at INTEGER,
    last_step INTEGER,
    recovery_json TEXT,
    updated_at INTEGER NOT NULL
  )`,
  // Devices a brand user has signed in from (keyed hashes only), so a sign-in from a new one can be reported.
  `CREATE TABLE IF NOT EXISTS brand_known_devices (
    email TEXT NOT NULL,
    device_hash TEXT NOT NULL,
    network_hash TEXT,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (email, device_hash)
  )`,
  `CREATE TABLE IF NOT EXISTS brand_workspace_security (
    org_id TEXT PRIMARY KEY,
    require_two_factor INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    updated_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS ba_account (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES ba_user(id) ON DELETE CASCADE,
    access_token TEXT,
    refresh_token TEXT,
    id_token TEXT,
    access_token_expires_at INTEGER,
    refresh_token_expires_at INTEGER,
    scope TEXT,
    password TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ba_account_user ON ba_account(user_id)`,
  `CREATE TABLE IF NOT EXISTS ba_verification (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER,
    updated_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS ba_organization (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    logo TEXT,
    created_at INTEGER NOT NULL,
    metadata TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS ba_member (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES ba_organization(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES ba_user(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ba_member_org_user ON ba_member(organization_id, user_id)`,
  `CREATE TABLE IF NOT EXISTS ba_invitation (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES ba_organization(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    expires_at INTEGER NOT NULL,
    inviter_id TEXT NOT NULL REFERENCES ba_user(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS workflow_runs (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT,
    workflow_name TEXT NOT NULL,
    cf_instance_id TEXT,
    trigger_source TEXT NOT NULL DEFAULT 'api',
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    input_json TEXT NOT NULL DEFAULT '{}',
    steps_json TEXT NOT NULL DEFAULT '[]',
    output_json TEXT,
    error_message TEXT,
    started_at INTEGER NOT NULL,
    completed_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_workflow_runs_org ON workflow_runs(org_id, started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS program_guardrails (
    program_id TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
    org_id TEXT NOT NULL,
    blocked_referrers_json TEXT NOT NULL DEFAULT '["joinhoney.com","retailmenot.com","rakuten.com","capitaloneshopping.com"]',
    blocked_utm_terms_json TEXT NOT NULL DEFAULT '[]',
    double_sided_enabled INTEGER NOT NULL DEFAULT 1,
    buyer_discount_label TEXT DEFAULT '20% OFF',
    buyer_discount_percent INTEGER DEFAULT 20,
    auto_issue_coupon_on_approve INTEGER NOT NULL DEFAULT 1,
    auto_create_short_link INTEGER NOT NULL DEFAULT 1,
    mlm_max_tiers INTEGER NOT NULL DEFAULT 2,
    custom_signup_fields_json TEXT NOT NULL DEFAULT '[{"key":"social_handle","label":"Primary Channel (YouTube / TikTok / Blog)","required":false},{"key":"audience_size","label":"Estimated Monthly Reach","required":false}]',
    custom_css TEXT DEFAULT '',
    default_locale TEXT NOT NULL DEFAULT 'en',
    i18n_overrides_json TEXT NOT NULL DEFAULT '{}',
    s2s_postback_url TEXT,
    non_commissionable_promos_json TEXT NOT NULL DEFAULT '[]',
    excluded_skus_json TEXT NOT NULL DEFAULT '[]',
    auto_rotate_leaked_coupons INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS affiliate_invitations (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    display_name TEXT,
    group_id TEXT REFERENCES affiliate_groups(id) ON DELETE SET NULL,
    custom_rate_bps INTEGER,
    invite_token TEXT NOT NULL UNIQUE,
    personal_message TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
    accepted_affiliate_id TEXT REFERENCES affiliates(id) ON DELETE SET NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_affiliate_invitations_org ON affiliate_invitations(org_id, program_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS creator_campaigns (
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
    requires_approval INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),
    deadline_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_creator_campaigns_prog ON creator_campaigns(org_id, program_id, status)`,
  `CREATE TABLE IF NOT EXISTS creator_deliverables (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_creator_deliverables_prog ON creator_deliverables(org_id, program_id, status, submitted_at DESC)`,
  `CREATE TABLE IF NOT EXISTS payout_requests (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    currency TEXT NOT NULL DEFAULT 'USD',
    requested_amount_minor INTEGER NOT NULL,
    payout_rail TEXT NOT NULL DEFAULT 'stripe_connect',
    destination_summary TEXT,
    tax_verified_snapshot INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'locked_in_batch', 'settled', 'held_missing_tax', 'failed_unlocked', 'rejected', 'canceled')),
    batch_id TEXT,
    payout_item_id TEXT,
    external_transfer_id TEXT,
    invoice_number TEXT NOT NULL,
    note TEXT,
    requested_at INTEGER NOT NULL,
    processed_at INTEGER,
    review_state TEXT,
    review_reason TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_payout_requests_prog ON payout_requests(org_id, program_id, status, requested_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_payout_requests_aff ON payout_requests(affiliate_id, requested_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_requests_one_open ON payout_requests(org_id, program_id, affiliate_id) WHERE status IN ('requested', 'locked_in_batch')`,
  `CREATE TABLE IF NOT EXISTS team_invitations (
    token_hash TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    revoked_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS payout_rail_configs (
    program_id TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
    org_id TEXT NOT NULL,
    execution_mode TEXT NOT NULL DEFAULT 'cloud_auto_payout' CHECK (execution_mode IN ('cloud_auto_payout', 'self_managed_api', 'manual_export')),
    schedule_frequency TEXT NOT NULL DEFAULT 'monthly_1st' CHECK (schedule_frequency IN ('manual', 'weekly', 'monthly_1st', 'instant_on_request')),
    require_verified_tax_form INTEGER NOT NULL DEFAULT 1,
    auto_settle_threshold_minor INTEGER NOT NULL DEFAULT 5000,
    stripe_secret_key_enc TEXT,
    stripe_key_kind TEXT,
    wise_api_token_enc TEXT,
    wise_profile_id TEXT,
    paypal_client_id TEXT,
    paypal_client_secret_enc TEXT,
    paypal_sandbox INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS affiliate_tax_profiles (
    affiliate_id TEXT PRIMARY KEY REFERENCES affiliates(id) ON DELETE CASCADE,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    legal_name TEXT NOT NULL,
    entity_type TEXT NOT NULL DEFAULT 'individual' CHECK (entity_type IN ('individual', 'corporation', 'llc', 'partnership')),
    country_code TEXT NOT NULL DEFAULT 'US',
    tax_form_type TEXT NOT NULL CHECK (tax_form_type IN ('W9', 'W8BEN', 'W8BENE', 'DAC7')),
    tin_last4 TEXT NOT NULL,
    tin_encrypted TEXT,
    tin_issuing_country TEXT,
    vat_id TEXT,
    birth_date TEXT,
    business_reg_number TEXT,
    permanent_establishment_countries_json TEXT DEFAULT '[]',
    backup_withholding_bps INTEGER NOT NULL DEFAULT 0,
    llc_tax_classification TEXT,
    address_line TEXT DEFAULT '',
    electronic_signature TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'verified' CHECK (status IN ('unsubmitted', 'pending_review', 'verified', 'rejected')),
    review_note TEXT,
    expires_at INTEGER,
    signed_at INTEGER NOT NULL,
    verified_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tax_profiles_prog_status ON affiliate_tax_profiles(org_id, program_id, status)`,
  // 1099-NEC e-filing (migration 0025). The payer (filer) details of a program: its EIN is AES-GCM
  // encrypted (`ein_enc`), only the last 4 digits are ever shown.
  `CREATE TABLE IF NOT EXISTS tax_payer_profiles (
    program_id TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
    org_id TEXT NOT NULL,
    legal_name TEXT NOT NULL,
    ein_enc TEXT,
    ein_last4 TEXT,
    address1 TEXT NOT NULL DEFAULT '',
    address2 TEXT,
    city TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    zip TEXT NOT NULL DEFAULT '',
    contact_name TEXT,
    phone TEXT,
    email TEXT,
    provider_business_id TEXT,
    updated_by TEXT,
    updated_at INTEGER NOT NULL
  )`,
  // The brand's corrections to one partner's 1099-NEC before filing (never the TIN: that comes from the W-9).
  `CREATE TABLE IF NOT EXISTS tax_1099_recipient_edits (
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    tax_year INTEGER NOT NULL,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    legal_name TEXT,
    tin_type TEXT CHECK (tin_type IS NULL OR tin_type IN ('SSN', 'EIN')),
    address1 TEXT,
    address2 TEXT,
    city TEXT,
    state TEXT,
    zip TEXT,
    box1_override_minor INTEGER,
    excluded INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    updated_by TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (program_id, tax_year, affiliate_id)
  )`,
  // One row per form sent to the e-file provider (originals and corrections). No full TIN is stored here.
  `CREATE TABLE IF NOT EXISTS tax_1099_filings (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    tax_year INTEGER NOT NULL,
    affiliate_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    provider TEXT NOT NULL,
    provider_mode TEXT NOT NULL CHECK (provider_mode IN ('sandbox', 'live')),
    kind TEXT NOT NULL DEFAULT 'original' CHECK (kind IN ('original', 'correction')),
    correction_type TEXT,
    previous_filing_id TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    submission_id TEXT,
    record_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'created', 'transmitted', 'sent_to_agency', 'accepted', 'accepted_with_errors', 'rejected', 'failed')),
    status_detail TEXT,
    box1_minor INTEGER NOT NULL DEFAULT 0,
    box4_minor INTEGER NOT NULL DEFAULT 0,
    recipient_name TEXT NOT NULL,
    tin_type TEXT NOT NULL,
    tin_last4 TEXT NOT NULL,
    address_json TEXT NOT NULL DEFAULT '{}',
    distribution TEXT NOT NULL DEFAULT 'postal' CHECK (distribution IN ('online', 'postal')),
    attested_by TEXT NOT NULL,
    attestation_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    transmitted_at INTEGER,
    status_checked_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tax_1099_filings_prog_year ON tax_1099_filings(org_id, program_id, tax_year, affiliate_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tax_1099_filings_aff ON tax_1099_filings(affiliate_id, tax_year)`,
  // Append-only history of a partner's e-delivery consents and withdrawals, with the disclosure version (migration 0026).
  `CREATE TABLE IF NOT EXISTS tax_1099_e_delivery_consents (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('consented', 'withdrawn')),
    disclosure_version TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tax_1099_e_delivery_consents_aff ON tax_1099_e_delivery_consents(org_id, affiliate_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS payout_provider_webhooks (
    program_id TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
    org_id TEXT NOT NULL,
    webhook_token TEXT NOT NULL UNIQUE,
    stripe_webhook_secret_enc TEXT,
    wise_webhook_secret_enc TEXT,
    paypal_webhook_secret_enc TEXT,
    usdc_api_key_enc TEXT,
    usdc_webhook_secret_enc TEXT,
    usdc_network TEXT NOT NULL DEFAULT 'base' CHECK (usdc_network IN ('base', 'polygon', 'arbitrum', 'solana')),
    usdc_api_base TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS payout_webhook_events (
    event_id TEXT NOT NULL,
    org_id TEXT NOT NULL,
    program_id TEXT,
    provider TEXT NOT NULL,
    payout_item_id TEXT,
    event_type TEXT NOT NULL,
    status_applied TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    processed_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, provider, event_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_payout_webhook_events_item ON payout_webhook_events(org_id, payout_item_id) WHERE payout_item_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS refund_events (
    idempotency_key TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    conversion_id TEXT NOT NULL,
    refund_amount_minor INTEGER NOT NULL,
    event_kind TEXT NOT NULL DEFAULT 'refund' CHECK (event_kind IN ('refund', 'dispute')),
    created_at INTEGER NOT NULL
  )`,
  // Customer journey steps that live nowhere else: sign-ups / leads (with their event name), promo
  // codes entered, trials, churn and milestones the brand sends (POST /v1/events). Clicks, sales and
  // refunds are read from their own tables. dedupe_key makes browser + server copies of one event count once.
  `CREATE TABLE IF NOT EXISTS customer_events (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
    customer_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('signup', 'coupon', 'trial_started', 'churned', 'event')),
    event_name TEXT,
    affiliate_id TEXT,
    click_id TEXT,
    coupon_id TEXT,
    source TEXT NOT NULL DEFAULT 'server' CHECK (source IN ('browser', 'server', 'connector')),
    properties_json TEXT,
    dedupe_key TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_events_dedupe ON customer_events(org_id, env_mode, dedupe_key)`,
  `CREATE INDEX IF NOT EXISTS idx_customer_events_customer ON customer_events(org_id, customer_id, occurred_at)`,
  // A customer's path to their first sale (partner touches in order), saved at that sale so the paths
  // report outlives the raw clicks (deleted by click retention). Erased with the customer.
  `CREATE TABLE IF NOT EXISTS customer_paths (
    customer_id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    first_touch_at INTEGER,
    first_sale_at INTEGER NOT NULL,
    touches_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_customer_paths_sale ON customer_paths(org_id, env_mode, first_sale_at)`,
  `CREATE TABLE IF NOT EXISTS creator_campaign_applications (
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
  )`,
  `CREATE TABLE IF NOT EXISTS deal_registrations (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    prospect_email TEXT NOT NULL,
    normalized_email_hash TEXT NOT NULL,
    prospect_domain TEXT,
    company_name TEXT NOT NULL,
    contact_name TEXT,
    estimated_value_minor INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    notes TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'pending', 'approved', 'rejected', 'converted', 'expired')),
    reviewer_note TEXT,
    converted_customer_id TEXT,
    expires_at INTEGER NOT NULL,
    gdpr_redacted_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0,
    reviewed_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_deal_regs_prog ON deal_registrations(org_id, program_id, env_mode, status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_deal_regs_email ON deal_registrations(org_id, program_id, env_mode, normalized_email_hash)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_regs_active_prospect ON deal_registrations(org_id, program_id, env_mode, normalized_email_hash) WHERE status IN ('submitted', 'pending', 'approved')`,
  `CREATE TABLE IF NOT EXISTS system_locks (
    lock_key TEXT PRIMARY KEY,
    owner_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_rate_limits (
    bucket_key TEXT NOT NULL,
    attempted_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_bucket ON auth_rate_limits(bucket_key, attempted_at)`,
  `CREATE TABLE IF NOT EXISTS portal_sso_jti_consumed (
    jti TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    affiliate_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_portal_sso_jti_exp ON portal_sso_jti_consumed(expires_at)`,
  // Passwordless sign-in links: only the SHA-256 digest of the emailed token is stored. A row is
  // bound to one purpose + org + email (+ membership) and spent once by an atomic compare-and-set.
  `CREATE TABLE IF NOT EXISTS auth_magic_links (
    token_hash TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    org_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    email TEXT NOT NULL,
    return_to TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_magic_links_email ON auth_magic_links(purpose, org_id, email, consumed_at)`,
  `CREATE INDEX IF NOT EXISTS idx_auth_magic_links_exp ON auth_magic_links(expires_at)`,
  `CREATE TABLE IF NOT EXISTS operation_idempotency (
    scope_key TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_operation_idempotency_exp ON operation_idempotency(expires_at)`,
  `CREATE TABLE IF NOT EXISTS partner_contracts (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    scope_type TEXT NOT NULL DEFAULT 'program' CHECK (scope_type IN ('program', 'group', 'affiliate')),
    scope_target_id TEXT,
    title TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    summary_note TEXT DEFAULT '',
    body_markdown TEXT NOT NULL,
    content_sha256_hex TEXT NOT NULL,
    require_acceptance_before_payout INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    created_by_actor TEXT DEFAULT 'console',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_contracts_prog ON partner_contracts(org_id, program_id, active, version DESC)`,
  `CREATE TABLE IF NOT EXISTS partner_contract_acceptances (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    contract_id TEXT NOT NULL REFERENCES partner_contracts(id) ON DELETE CASCADE,
    contract_version INTEGER NOT NULL,
    affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
    signer_full_name TEXT NOT NULL,
    signer_email TEXT NOT NULL,
    signer_ip_hash TEXT NOT NULL,
    user_agent TEXT DEFAULT '',
    content_sha256_hex TEXT NOT NULL,
    accepted_at INTEGER NOT NULL,
    UNIQUE (contract_id, contract_version, affiliate_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_partner_contract_accept_aff ON partner_contract_acceptances(org_id, affiliate_id, accepted_at DESC)`,
  `CREATE TABLE IF NOT EXISTS pending_webhook_refunds (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    external_order_id TEXT NOT NULL,
    alternate_order_id TEXT,
    external_event_id TEXT NOT NULL,
    refund_amount_minor INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    is_cumulative_refund INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    full_refund INTEGER NOT NULL DEFAULT 0,
    is_net_of_tax INTEGER NOT NULL DEFAULT 0,
    is_dispute INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    UNIQUE(org_id, program_id, external_event_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pending_wh_refunds_order ON pending_webhook_refunds(org_id, program_id, env_mode, external_order_id)`,
  // Ledger entries a request is about to post, written with the commission change they belong to and removed
  // once posted (see ledger-intents.ts). Normally empty.
  `CREATE TABLE IF NOT EXISTS ledger_post_intents (
    idempotency_key TEXT NOT NULL,
    org_id TEXT NOT NULL,
    program_id TEXT NOT NULL,
    env_mode TEXT NOT NULL DEFAULT 'live',
    posts_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    taken_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (org_id, program_id, env_mode, idempotency_key)
  )`,
];

/**
 * Lookup indexes, applied after the tables (and any rebuild of an older table) are in place. On D1 every row
 * a query looks at is billed and every query of a database runs on one thread, so nothing may read a whole
 * table (tests/no-full-table-scans.test.ts checks every statement in the sources).
 *
 * How these are laid out:
 * - An id that is unique on its own (affiliate, conversion, batch…) comes first and org_id second. With
 *   org_id first and no statistics, SQLite may walk a whole workspace instead of a handful of rows.
 * - "Newest first" lists use (org_id, <time> DESC), so a page of 50 reads about 50 rows.
 * - Work queues and rarely set columns use partial indexes: they stay small and cost nothing to write otherwise.
 * - Each index adds one billed row to every write of its table. Add one only for a query that needs it.
 *
 * There are deliberately no table statistics (`ANALYZE`, `PRAGMA optimize`). Taken while one workspace holds most
 * rows, they tell SQLite that org_id narrows nothing down, and it then reads the whole table for every other
 * workspace until the table has grown about tenfold. Without them a plan depends only on the query and the
 * indexes, so the test checks what production does. Where SQLite would pick "all rows of the workspace" over the
 * index of a specific id, the query says so with a unary plus: `+org_id = ?` filters but is never used for lookup.
 *
 * To change a definition, add it under a new name and retire the old name below: IF NOT EXISTS keeps the old one.
 */
export const DATA_PLANE_LOOKUP_INDEXES: string[] = [
  "CREATE INDEX IF NOT EXISTS idx_billing_events_waiting ON billing_events(org_id, env_mode, waiting_customer_id) WHERE waiting_customer_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_admin_users_email_lower ON admin_users(LOWER(email), org_id)",
  "CREATE INDEX IF NOT EXISTS idx_admin_users_org ON admin_users(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_affiliate_balances_org ON affiliate_balances_projection(org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_affiliate_invitations_accepted ON affiliate_invitations(accepted_affiliate_id) WHERE accepted_affiliate_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliate_invitations_email ON affiliate_invitations(LOWER(email), org_id)",
  "CREATE INDEX IF NOT EXISTS idx_affiliate_invitations_group ON affiliate_invitations(group_id) WHERE group_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_approved ON affiliates(approved_at) WHERE approved_at IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_coupon_sync ON affiliates(id) WHERE instr(application_answers_json, 'couponStoreSyncPending') > 0",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_email_lower ON affiliates(LOWER(email), org_id, program_id, env_mode)",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_group ON affiliates(group_id) WHERE group_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_handle_lower ON affiliates(LOWER(referral_handle), org_id, program_id, env_mode)",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_legacy_id ON affiliates(external_legacy_id, org_id, program_id) WHERE external_legacy_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_legacy_lower ON affiliates(LOWER(external_legacy_id), org_id, program_id) WHERE external_legacy_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_normalized ON affiliates(normalized_email, org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_org_status ON affiliates(org_id, env_mode, status, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_org_time ON affiliates(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_parent_id ON affiliates(parent_affiliate_id, org_id) WHERE parent_affiliate_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_passport ON affiliates(creator_passport_id, org_id) WHERE creator_passport_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_payout_key ON affiliates(payout_dest_key, org_id, program_id) WHERE payout_dest_key IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_payout_key_todo ON affiliates(program_id) WHERE payout_details_encrypted IS NOT NULL AND payout_dest_key IS NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_pending ON affiliates(org_id, program_id, env_mode, created_at) WHERE status = 'pending'",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_portal_ip ON affiliates(last_portal_ip_subnet, program_id) WHERE last_portal_ip_subnet IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_affiliates_prog_status ON affiliates(program_id, org_id, env_mode, status)",
  "CREATE INDEX IF NOT EXISTS idx_clicks_customer_time ON attributed_clicks(customer_id, org_id, clicked_at) WHERE customer_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_clicks_ip_time ON attributed_clicks(clicked_at) WHERE ip_subnet_hash IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_clicks_link_time ON attributed_clicks(link_id, env_mode, clicked_at) WHERE link_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_clicks_org_time ON attributed_clicks(org_id, clicked_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_clicks_prog_time ON attributed_clicks(program_id, clicked_at)",
  "CREATE INDEX IF NOT EXISTS idx_clicks_unclassified ON attributed_clicks(clicked_at) WHERE channel IS NULL",
  "CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs(target_id, action, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_auth_magic_links_org ON auth_magic_links(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_time ON auth_rate_limits(attempted_at)",
  "CREATE INDEX IF NOT EXISTS idx_automation_triggers_org ON automation_triggers(org_id, program_id, event_type)",
  "CREATE INDEX IF NOT EXISTS idx_ba_invitation_inviter ON ba_invitation(inviter_id)",
  "CREATE INDEX IF NOT EXISTS idx_ba_invitation_org ON ba_invitation(organization_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_ba_member_user ON ba_member(user_id)",
  "CREATE INDEX IF NOT EXISTS idx_ba_session_exp ON ba_session(expires_at)",
  "CREATE INDEX IF NOT EXISTS idx_ba_user_email_lower ON ba_user(LOWER(email))",
  "CREATE INDEX IF NOT EXISTS idx_ba_verif_exp ON ba_verification(expires_at)",
  "CREATE INDEX IF NOT EXISTS idx_ba_verif_ident ON ba_verification(identifier)",
  "CREATE INDEX IF NOT EXISTS idx_source_deliveries_lost ON webhook_source_deliveries(org_id, received_at) WHERE outcome IN ('refused', 'not_valid', 'invalid_signature')",
  "CREATE INDEX IF NOT EXISTS idx_billing_events_lost ON billing_events(org_id, env_mode, received_at) WHERE outcome IN ('refused', 'error')",
  "CREATE INDEX IF NOT EXISTS idx_billing_events_order ON billing_events(external_order_id, org_id) WHERE event_json IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_click_rollups_affiliate ON click_daily_rollups(affiliate_id, org_id, day_utc)",
  "CREATE INDEX IF NOT EXISTS idx_click_rollups_day ON click_daily_rollups(org_id, env_mode, day_utc)",
  "CREATE INDEX IF NOT EXISTS idx_comm_rules_program ON commission_rules(program_id, active, priority DESC)",
  "CREATE INDEX IF NOT EXISTS idx_commissions_aff_time ON commissions(affiliate_id, org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_commissions_bonus ON commissions(bonus_id) WHERE bonus_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_commissions_conversion ON commissions(conversion_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_commissions_item ON commissions(payout_item_id, org_id) WHERE payout_item_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_commissions_ledger_tx ON commissions(ledger_tx_id) WHERE ledger_tx_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_commissions_next_release ON commissions(org_id, program_id, env_mode, matures_at) WHERE status = 'pending'",
  "CREATE INDEX IF NOT EXISTS idx_commissions_org_time ON commissions(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_conversions_aff_time ON conversions(affiliate_id, org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_conversions_alt_order_id ON conversions(alternate_order_id, org_id, program_id) WHERE alternate_order_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_conversions_click ON conversions(click_id) WHERE click_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_conversions_coupon ON conversions(coupon_id) WHERE coupon_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_conversions_customer ON conversions(customer_id, org_id, created_at) WHERE customer_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_conversions_held ON conversions(org_id, program_id, env_mode, created_at) WHERE status = 'flagged_hold'",
  "CREATE INDEX IF NOT EXISTS idx_conversions_order_id ON conversions(external_order_id, org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_conversions_org_time ON conversions(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_conversions_prog_status ON conversions(program_id, org_id, env_mode, status, matures_at)",
  "CREATE INDEX IF NOT EXISTS idx_coupons_aff_status ON coupons(affiliate_id, org_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_coupons_code ON coupons(code, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_coupons_code_upper ON coupons(UPPER(code), org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_coupons_org_time ON coupons(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_coupons_safelink_expiry ON coupons(expires_at) WHERE status = 'active' AND is_safelink = 1",
  "CREATE INDEX IF NOT EXISTS idx_coupons_stripe_promo_id ON coupons(stripe_promotion_code_id, org_id) WHERE stripe_promotion_code_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_creative_assets_org ON creative_assets(org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_creative_assets_program ON creative_assets(program_id)",
  "CREATE INDEX IF NOT EXISTS idx_campaign_apps_aff ON creator_campaign_applications(affiliate_id)",
  "CREATE INDEX IF NOT EXISTS idx_campaign_apps_org ON creator_campaign_applications(org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_creator_campaigns_program ON creator_campaigns(program_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_creator_deliverables_aff ON creator_deliverables(affiliate_id, submitted_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_creator_deliverables_campaign ON creator_deliverables(campaign_id, affiliate_id)",
  "CREATE INDEX IF NOT EXISTS idx_customer_aliases_customer ON customer_aliases(customer_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_customers_aff ON customers(affiliate_id, org_id, subscription_status)",
  "CREATE INDEX IF NOT EXISTS idx_customers_apple_token_lower ON customers(org_id, program_id, LOWER(apple_app_account_token)) WHERE apple_app_account_token IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_customers_click ON customers(click_id) WHERE click_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_customers_client_token_lower ON customers(org_id, program_id, LOWER(client_apple_token_uuid)) WHERE client_apple_token_uuid IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_customers_coupon ON customers(coupon_id) WHERE coupon_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_customers_external ON customers(external_id, org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_customers_hash ON customers(normalized_email_hash, org_id, program_id) WHERE normalized_email_hash IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_customers_org_time ON customers(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_customers_second_aff ON customers(secondary_affiliate_id, org_id) WHERE secondary_affiliate_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_customers_stripe_id ON customers(stripe_customer_id, org_id, program_id) WHERE stripe_customer_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_deal_regs_affiliate ON deal_registrations(affiliate_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_deal_regs_customer ON deal_registrations(converted_customer_id) WHERE converted_customer_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_deal_regs_hash ON deal_registrations(normalized_email_hash, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_deal_regs_prospect ON deal_registrations(LOWER(prospect_email), org_id)",
  "CREATE INDEX IF NOT EXISTS idx_email_deliveries_to ON email_deliveries(LOWER(to_email))",
  "CREATE INDEX IF NOT EXISTS idx_fraud_flags_affiliate ON fraud_flags(affiliate_id) WHERE affiliate_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_fraud_flags_conversion ON fraud_flags(conversion_id, org_id) WHERE conversion_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_fraud_flags_coupon ON fraud_flags(coupon_id) WHERE coupon_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_fraud_flags_open ON fraud_flags(org_id, env_mode, created_at DESC) WHERE resolution = 'open'",
  "CREATE INDEX IF NOT EXISTS idx_fraud_flags_org_time ON fraud_flags(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_imported_commissions_customer ON imported_commissions(customer_id) WHERE customer_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_imported_commissions_source ON imported_commissions(source_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_ledger_proj_bad_debt ON ledger_entries_projection(org_id, program_id, env_mode) WHERE account_code = 'BAD_DEBT_CLAWBACK_EXPENSE'",
  "CREATE INDEX IF NOT EXISTS idx_ledger_proj_org_seq ON ledger_entries_projection(org_id, tx_seq DESC)",
  "CREATE INDEX IF NOT EXISTS idx_ledger_proj_write_off ON ledger_entries_projection(account_code, org_id, program_id, env_mode) WHERE tx_type = 'bad_debt_writeoff'",
  "CREATE INDEX IF NOT EXISTS idx_api_keys_creator ON local_api_keys(created_by_user_id) WHERE created_by_user_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_api_keys_org ON local_api_keys(org_id, key_type)",
  "CREATE INDEX IF NOT EXISTS idx_api_keys_secret ON local_api_keys(secret_sha256_hex) WHERE secret_sha256_hex IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_migration_imports_org ON migration_imports(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_bonus_awards_affiliate ON milestone_bonus_awards(affiliate_id)",
  "CREATE INDEX IF NOT EXISTS idx_bonus_awards_commission ON milestone_bonus_awards(commission_id)",
  "CREATE INDEX IF NOT EXISTS idx_bonus_awards_org ON milestone_bonus_awards(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_ledger_post_intents_queue ON ledger_post_intents(taken_at, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_milestone_bonuses_org ON milestone_bonuses(org_id, program_id)",
  "CREATE INDEX IF NOT EXISTS idx_operation_idempotency_org ON operation_idempotency(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_order_aliases_alias ON order_aliases(alias_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_order_aliases_conversion ON order_aliases(conversion_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_partner_announcements_org ON partner_announcements(org_id, program_id, published_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_application_screenings_org ON partner_application_screenings(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_contract_accept_aff ON partner_contract_acceptances(affiliate_id)",
  "CREATE INDEX IF NOT EXISTS idx_partner_mcp_tokens_affiliate ON partner_mcp_tokens(affiliate_id)",
  "CREATE INDEX IF NOT EXISTS idx_partner_messages_aff ON partner_messages(affiliate_id, org_id, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_postback_deliveries_created ON partner_postback_deliveries(created_at)",
  "CREATE INDEX IF NOT EXISTS idx_postback_deliveries_org ON partner_postback_deliveries(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_partner_postbacks_org ON partner_postbacks(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_partner_retainers_org ON partner_retainers(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_partner_team_email ON partner_team_members(LOWER(email))",
  "CREATE INDEX IF NOT EXISTS idx_partner_team_members_aff ON partner_team_members(affiliate_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_payout_batches_open ON payout_batches(created_at) WHERE status IN ('awaiting_funding', 'processing')",
  "CREATE INDEX IF NOT EXISTS idx_payout_batches_draft ON payout_batches(created_at) WHERE status = 'draft'",
  "CREATE INDEX IF NOT EXISTS idx_email_deliveries_program ON email_deliveries(org_id, program_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_payout_items_affiliate ON payout_items(affiliate_id, org_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_payout_items_batch_status ON payout_items(batch_id, org_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_payout_items_org ON payout_items(org_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_payout_items_sent ON payout_items(created_at) WHERE status = 'sent'",
  "CREATE INDEX IF NOT EXISTS idx_payout_provider_webhooks_org ON payout_provider_webhooks(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_payout_rail_configs_org ON payout_rail_configs(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_payout_requests_item ON payout_requests(payout_item_id, org_id) WHERE payout_item_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_payout_requests_open ON payout_requests(org_id, requested_at DESC) WHERE status = 'requested'",
  "CREATE INDEX IF NOT EXISTS idx_payout_requests_org_time ON payout_requests(org_id, requested_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_payout_requests_review ON payout_requests(processed_at) WHERE review_state = 'needs_review'",
  "CREATE INDEX IF NOT EXISTS idx_pending_wh_refunds_alt ON pending_webhook_refunds(alternate_order_id, org_id) WHERE alternate_order_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_pending_wh_refunds_exp ON pending_webhook_refunds(expires_at)",
  "CREATE INDEX IF NOT EXISTS idx_pending_wh_refunds_ext ON pending_webhook_refunds(external_order_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_portal_sso_jti_org ON portal_sso_jti_consumed(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_program_guardrails_org ON program_guardrails(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_referral_links_aff ON referral_links(affiliate_id, org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_referral_links_org_time ON referral_links(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_referral_links_slug_lower ON referral_links(org_id, LOWER(short_slug), program_id)",
  "CREATE INDEX IF NOT EXISTS idx_refund_events_conversion ON refund_events(conversion_id, org_id)",
  "CREATE INDEX IF NOT EXISTS idx_refund_events_org ON refund_events(org_id, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_retired_short_slugs_slug ON retired_short_slugs(short_slug)",
  "CREATE INDEX IF NOT EXISTS idx_tax_edits_affiliate ON tax_1099_recipient_edits(affiliate_id)",
  "CREATE INDEX IF NOT EXISTS idx_tax_edits_org ON tax_1099_recipient_edits(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_tax_payer_org ON tax_payer_profiles(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_team_invitations_email ON team_invitations(LOWER(email), org_id)",
  "CREATE INDEX IF NOT EXISTS idx_team_invitations_org ON team_invitations(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_trademark_tasks_org ON trademark_search_tasks(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_ep_time ON webhook_deliveries(endpoint_id, org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_org_time ON webhook_deliveries(org_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_retry_event ON webhook_deliveries(event_id, org_id) WHERE next_retry_at IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_source_deliveries_org ON webhook_source_deliveries(org_id)",
  "CREATE INDEX IF NOT EXISTS idx_source_deliveries_payload ON webhook_source_deliveries(received_at) WHERE payload_json IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_workflow_runs_instance ON workflow_runs(cf_instance_id)",
];

/** Indexes replaced by the ones above (or never used by any query). Dropped from existing databases. */
export const DATA_PLANE_RETIRED_INDEXES: string[] = [
  "idx_affiliates_legacy",
  "idx_affiliates_norm_email",
  "idx_affiliates_org_email_lower",
  "idx_affiliates_parent",
  "idx_affiliates_program_status",
  "idx_clicks_clicked_at",
  "idx_clicks_customer",
  "idx_clicks_expiry_cleanup",
  "idx_clicks_link",
  "idx_clicks_previous",
  "idx_commissions_conv",
  "idx_commissions_payout_item",
  "idx_conversions_affiliate",
  "idx_conversions_alt_order",
  "idx_conversions_env_order",
  "idx_conversions_maturation",
  "idx_conversions_order",
  "idx_coupons_affiliate",
  "idx_coupons_stripe_promo",
  "idx_customer_aliases_cus",
  "idx_customers_affiliate",
  "idx_customers_apple_token",
  "idx_customers_client_apple_token",
  "idx_customers_email_hash",
  "idx_customers_secondary_aff",
  "idx_customers_stripe",
  "idx_order_aliases_conv",
  "idx_partner_messages_thread",
  "idx_payout_items_aff",
  "idx_payout_items_batch",
  "idx_referral_links_affiliate",
  "idx_refund_events_conv",
  "idx_webhook_deliveries_endpoint",
];

const initializedDataPlaneDbs = new WeakSet<object>();

/**
 * Bump on every change to the upgrade code below (tests/schema-fingerprint.test.ts fails until you do); the
 * DDL and index lists are covered by the hash. Format: "<date>.<n>", always increasing.
 */
export const DATA_PLANE_SCHEMA_REVISION = "2027-01-02.3";
let dataPlaneSchemaVersion: string | null = null;

/**
 * "<revision>:<hash of the statements>", stored in the database so a cold start can skip the upgrade.
 *
 * Built only from data that is the same in every bundle. It used to include the upgrade function's own source
 * (`toString()`); the bundler renames variables differently per Worker, so Workers sharing one database each
 * saw a "different" schema and re-ran the whole upgrade over each other several times a day.
 */
export function schemaVersion(revision: string, statements: readonly string[]): string {
  const text = statements.join("\n");
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return `${revision}:${a.toString(16)}${b.toString(16)}`;
}

/**
 * Whether the stored version needs no upgrade: the same one, or one written by newer code (during a rollout,
 * and after a rollback, an older Worker must not run its older upgrade over a newer schema).
 */
export function schemaIsCurrent(stored: string | null | undefined, mine: string): boolean {
  if (!stored) return false;
  if (stored === mine) return true;
  const parse = (v: string) => /^(\d{4}-\d{2}-\d{2})\.(\d+):/.exec(v);
  const s = parse(stored);
  const m = parse(mine);
  if (!s || !m) return false;
  return s[1]! > m[1]! || (s[1] === m[1] && Number(s[2]) > Number(m[2]));
}

/**
 * Runs index statements together; if one can't run (an older, unusual database), the others still do. An
 * index is only dropped when every new one exists, so a failed upgrade never leaves a lookup without one.
 */
export async function applyIndexStatements(db: D1Database, statements: readonly string[]): Promise<void> {
  if (!statements.length) return;
  await db.batch(statements.map((sql) => db.prepare(sql))).catch(async () => {
    let missing = false;
    for (const sql of statements) {
      if (missing && /^\s*DROP\s/i.test(sql)) continue;
      await db
        .prepare(sql)
        .run()
        .catch((err) => {
          missing = true;
          console.warn("[schema] index statement failed", sql.slice(0, 120), err instanceof Error ? err.message : String(err));
        });
    }
  });
}

/** What a statement of an upgrade may answer on a database that already has the change, or whose old rows don't allow it. */
const EXPECTED_UPGRADE_ERROR = /duplicate column|already exists|no such (?:table|column|index|trigger)|has no column|constraint failed|slug_retired|not authorized|syntax error/i;

/**
 * The database, noting every failure that says nothing about its structure (overloaded, timed out,
 * connection lost). The upgrade's steps each carry on after a failure; the version must not.
 */
export function watchUpgradeFailures(db: D1Database): { db: D1Database; failure: () => string | null } {
  let failure: string | null = null;
  const note = (err: unknown): never => {
    const message = err instanceof Error ? err.message : String(err);
    if (!EXPECTED_UPGRADE_ERROR.test(message)) failure ??= message;
    throw err;
  };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const watched = {
      bind: (...values: unknown[]) => wrap(stmt.bind(...values)),
      run: () => stmt.run().catch(note),
      all: () => stmt.all().catch(note),
      first: (column?: string) => (column === undefined ? stmt.first() : stmt.first(column)).catch(note),
      raw: (options?: { columnNames?: false }) => stmt.raw(options).catch(note),
    } as unknown as D1PreparedStatement;
    originals.set(watched, stmt);
    return watched;
  };
  const watchedDb = {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: (stmts: D1PreparedStatement[]) => db.batch(stmts.map((s) => originals.get(s) ?? s)).catch(note),
    exec: (sql: string) => db.exec(sql).catch(note),
  } as unknown as D1Database;
  return { db: watchedDb, failure: () => failure };
}

/** Prepares the database for use: upgrades its tables when needed, and loads the exchange rates. */
export async function applyDataPlaneSchema(target: D1Database): Promise<void> {
  await upgradeDataPlaneSchema(target);
  await loadFxRates(target);
}

async function upgradeDataPlaneSchema(target: D1Database): Promise<void> {
  if (target && typeof target === "object" && initializedDataPlaneDbs.has(target)) {
    return;
  }
  dataPlaneSchemaVersion ??= schemaVersion(DATA_PLANE_SCHEMA_REVISION, [
    ...DATA_PLANE_DDL_STATEMENTS,
    ...DATA_PLANE_LOOKUP_INDEXES,
    ...DATA_PLANE_RETIRED_INDEXES,
  ]);
  const stored = await target
    .prepare("SELECT value FROM data_plane_schema_meta WHERE key = 'fingerprint' LIMIT 1")
    .first<{ value: string }>()
    .catch(() => null);
  if (schemaIsCurrent(stored?.value, dataPlaneSchemaVersion)) {
    if (target && typeof target === "object") initializedDataPlaneDbs.add(target);
    return;
  }
  const { db, failure } = watchUpgradeFailures(target);
  const tableStmts = DATA_PLANE_DDL_STATEMENTS.filter((s) => !/^\s*CREATE\s+(UNIQUE\s+)?INDEX/i.test(s)).map((sql) =>
    db.prepare(sql),
  );
  const indexStmts = DATA_PLANE_DDL_STATEMENTS.filter((s) => /^\s*CREATE\s+(UNIQUE\s+)?INDEX/i.test(s)).map((sql) =>
    db.prepare(sql),
  );
  await db.batch(tableStmts);

  // Idempotent forward-migrations for existing D1 SQLite databases
  const safeAlters = [
    "ALTER TABLE programs ADD COLUMN allow_reattribution_after_churn_days INTEGER",
    // Per-group hold override (NULL = use the program's hold window).
    "ALTER TABLE affiliate_groups ADD COLUMN hold_window_days INTEGER",
    "ALTER TABLE affiliates ADD COLUMN rejection_reason TEXT",
    "ALTER TABLE affiliates ADD COLUMN password_updated_at INTEGER",
    "ALTER TABLE affiliates ADD COLUMN preferred_locale TEXT DEFAULT 'en'",
    "ALTER TABLE affiliates ADD COLUMN preferred_coupon_code TEXT",
    "ALTER TABLE customers ADD COLUMN sub2 TEXT",
    "ALTER TABLE customers ADD COLUMN sub3 TEXT",
    "ALTER TABLE customers ADD COLUMN sub4 TEXT",
    "ALTER TABLE customers ADD COLUMN sub5 TEXT",
    "ALTER TABLE customers ADD COLUMN churned_at INTEGER",
    "ALTER TABLE customers ADD COLUMN attribution_blocked INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE affiliate_balances_projection ADD COLUMN env_mode TEXT NOT NULL DEFAULT 'live'",
    "ALTER TABLE ledger_entries_projection ADD COLUMN env_mode TEXT NOT NULL DEFAULT 'live'",
    "ALTER TABLE payout_batches ADD COLUMN env_mode TEXT NOT NULL DEFAULT 'live'",
    // When the batch entered `processing` (a funded batch can wait days in `awaiting_funding` first).
    "ALTER TABLE payout_batches ADD COLUMN processing_started_at INTEGER",
    "ALTER TABLE creator_campaigns ADD COLUMN requires_approval INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE payout_provider_webhooks ADD COLUMN stripe_webhook_secret_enc TEXT",
    "ALTER TABLE payout_provider_webhooks ADD COLUMN wise_webhook_secret_enc TEXT",
    "ALTER TABLE payout_provider_webhooks ADD COLUMN paypal_webhook_secret_enc TEXT",
    // USDC webhooks are verified with their own secret, never with the USDC API key.
    "ALTER TABLE payout_provider_webhooks ADD COLUMN usdc_webhook_secret_enc TEXT",
    "ALTER TABLE program_guardrails ADD COLUMN default_locale TEXT NOT NULL DEFAULT 'en'",
    "ALTER TABLE program_guardrails ADD COLUMN i18n_overrides_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN review_note TEXT",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN expires_at INTEGER",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN tin_encrypted TEXT",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN tin_issuing_country TEXT",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN vat_id TEXT",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN birth_date TEXT",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN business_reg_number TEXT",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN permanent_establishment_countries_json TEXT DEFAULT '[]'",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN backup_withholding_bps INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE milestone_bonus_awards ADD COLUMN award_period_key TEXT NOT NULL DEFAULT 'lifetime'",
    "ALTER TABLE coupons ADD COLUMN is_safelink INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE coupons ADD COLUMN parent_coupon_id TEXT",
    "ALTER TABLE customers ADD COLUMN secondary_affiliate_id TEXT",
    "ALTER TABLE customers ADD COLUMN gdpr_redacted_at INTEGER",
    "ALTER TABLE deal_registrations ADD COLUMN gdpr_redacted_at INTEGER",
    "ALTER TABLE conversions ADD COLUMN alternate_order_id TEXT",
    "ALTER TABLE admin_users ADD COLUMN password_updated_at INTEGER",
    "ALTER TABLE commission_rules ADD COLUMN country_codes_json TEXT",
    "ALTER TABLE commission_rules ADD COLUMN later_rate_bps INTEGER",
    "ALTER TABLE commission_rules ADD COLUMN later_rate_after_days INTEGER",
    "ALTER TABLE commission_rules ADD COLUMN min_customer_revenue_minor INTEGER",
    "ALTER TABLE commission_rules ADD COLUMN max_commission_per_partner_minor INTEGER",
    "ALTER TABLE payout_items ADD COLUMN tax_withheld_minor INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE partner_announcements ADD COLUMN env_mode TEXT NOT NULL DEFAULT 'live'",
    "ALTER TABLE programs ADD COLUMN protected_slug_terms_json TEXT",
    "ALTER TABLE refund_events ADD COLUMN event_kind TEXT NOT NULL DEFAULT 'refund'",
    "ALTER TABLE program_guardrails ADD COLUMN s2s_postback_url TEXT",
    "ALTER TABLE programs ADD COLUMN custom_domain TEXT",
    "ALTER TABLE programs ADD COLUMN post_termination_sunset_days INTEGER",
    "ALTER TABLE program_guardrails ADD COLUMN non_commissionable_promos_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE program_guardrails ADD COLUMN excluded_skus_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE program_guardrails ADD COLUMN auto_rotate_leaked_coupons INTEGER NOT NULL DEFAULT 0",
    // Conversion paths: a click knows its customer (once identified), the click before it in the same
    // browser, its campaign tags and a coarse device; a conversion knows the click it was credited to.
    "ALTER TABLE attributed_clicks ADD COLUMN customer_id TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN previous_click_id TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN utm_source TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN utm_medium TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN utm_campaign TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN utm_content TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN utm_term TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN device_type TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN device_os TEXT",
    "ALTER TABLE conversions ADD COLUMN click_id TEXT",
    // Click retention: raw clicks no customer or sale depends on are deleted after the program's
    // retention (program_guardrails.click_retention_months, default in service.ts); their count is kept
    // on the link (archived_clicks) and in the daily rollups.
    "ALTER TABLE referral_links ADD COLUMN archived_clicks INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE program_guardrails ADD COLUMN click_retention_months INTEGER",
    // The click behind a sale, kept on the sale as attribution evidence after raw clicks are deleted.
    "ALTER TABLE conversions ADD COLUMN click_evidence_json TEXT",
    // Traffic channel of each click (GA4 default channel group order; core/channels.ts) and the rules version.
    "ALTER TABLE attributed_clicks ADD COLUMN channel TEXT",
    "ALTER TABLE attributed_clicks ADD COLUMN channel_rules_version INTEGER",
    // The consent mode the program's tracking script last reported (of.js data-consent; "none" = stores
    // without asking), for the EU/UK consent check in tracking health.
    "ALTER TABLE programs ADD COLUMN observed_consent_mode TEXT",
    "ALTER TABLE programs ADD COLUMN observed_consent_at INTEGER",
    // "auto": visitors from the EEA, UK and Switzerland get nothing stored until consent (new programs);
    // "site" (or NULL, programs created before): the site's script tag decides (data-consent).
    "ALTER TABLE programs ADD COLUMN consent_policy TEXT",
    // Commission policies: one-time purchases (credit packs, add-ons) "as_payment" (NULL) /
    // "first_purchase_only" / "exclude"; days from referral to first payment (NULL = no limit);
    // refunds "always" (NULL) / "until_paid" / "within_days" + refund_clawback_days.
    "ALTER TABLE programs ADD COLUMN one_time_purchase_policy TEXT",
    "ALTER TABLE programs ADD COLUMN first_purchase_window_days INTEGER",
    "ALTER TABLE programs ADD COLUMN refund_clawback_policy TEXT",
    "ALTER TABLE programs ADD COLUMN refund_clawback_days INTEGER",
    // Per-tier overrides of the same policies (NULL = the program's; first_purchase_window_days 0 = no limit).
    "ALTER TABLE affiliate_groups ADD COLUMN one_time_purchase_policy TEXT",
    "ALTER TABLE affiliate_groups ADD COLUMN first_purchase_window_days INTEGER",
    "ALTER TABLE affiliate_groups ADD COLUMN refund_clawback_policy TEXT",
    "ALTER TABLE affiliate_groups ADD COLUMN refund_clawback_days INTEGER",
    // Commission review: NULL/"auto" (no review), "first_sale" (each new customer's first sale waits in
    // the review queue), "all" (every sale waits for the brand's approval).
    "ALTER TABLE programs ADD COLUMN commission_review TEXT",
    // In-app offers shown for every partner's code that has none of its own.
    "ALTER TABLE programs ADD COLUMN mobile_offering_key TEXT",
    "ALTER TABLE programs ADD COLUMN apple_offer_identifier TEXT",
    "ALTER TABLE programs ADD COLUMN google_play_offer_id TEXT",
    // 1: partners share only links to the program's own site; its short links are off (see short-slugs.ts).
    "ALTER TABLE programs ADD COLUMN site_links_only INTEGER NOT NULL DEFAULT 0",
    // The buyer of an app sale without a partner, for an hour: their code may arrive after the sale.
    "ALTER TABLE billing_events ADD COLUMN waiting_customer_id TEXT",
    // Monthly payouts run on this day of the month (1-28; NULL = 1).
    "ALTER TABLE payout_rail_configs ADD COLUMN schedule_day_of_month INTEGER",
    "ALTER TABLE affiliates ADD COLUMN payout_updated_at INTEGER",
    "ALTER TABLE affiliates ADD COLUMN paused_at INTEGER",
    "ALTER TABLE affiliates ADD COLUMN is_approved_agency INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE affiliates ADD COLUMN email_verified_at INTEGER",
    "ALTER TABLE customers ADD COLUMN google_obfuscated_account_id TEXT",
    "ALTER TABLE webhook_endpoints ADD COLUMN previous_signing_secret_enc TEXT",
    "ALTER TABLE webhook_endpoints ADD COLUMN previous_secret_expires_at INTEGER",
    "ALTER TABLE webhook_endpoints ADD COLUMN signature_format TEXT NOT NULL DEFAULT 'openfiliate_v1'",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN llc_tax_classification TEXT",
    "ALTER TABLE local_api_keys ADD COLUMN created_by_role TEXT NOT NULL DEFAULT 'owner'",
    "ALTER TABLE local_api_keys ADD COLUMN created_by_user_id TEXT",
    "ALTER TABLE admin_users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE customers ADD COLUMN client_apple_token_uuid TEXT",
    // Merchant review loop: when an application was declined (re-apply cooldown), why it was held
    // for manual review instead of auto-approved, and when the partner last used their portal.
    "ALTER TABLE affiliates ADD COLUMN rejected_at INTEGER",
    "ALTER TABLE affiliates ADD COLUMN risk_flags_json TEXT",
    "ALTER TABLE affiliates ADD COLUMN last_seen_at INTEGER",
    "ALTER TABLE affiliates ADD COLUMN email_prefs_json TEXT",
    // NULL = 30-day re-apply cooldown, 0 = immediately, -1 = never. Auto-expiry is off when NULL.
    "ALTER TABLE program_guardrails ADD COLUMN reapply_cooldown_days INTEGER",
    "ALTER TABLE program_guardrails ADD COLUMN pending_auto_expire_days INTEGER",
    // 1 = new applications need a work email (no Gmail, Outlook, Yahoo, ...). Invited partners are exempt.
    "ALTER TABLE program_guardrails ADD COLUMN require_business_email INTEGER",
    // Getting-started emails to newly approved partners: NULL or 1 = on, 0 = off.
    "ALTER TABLE program_guardrails ADD COLUMN onboarding_emails INTEGER",
    // Plain-language description of a good partner; when set (and Workers AI is bound), new applications get an advisory fit score.
    "ALTER TABLE program_guardrails ADD COLUMN ai_screening_criteria TEXT",
    // How a captured webhook-source delivery was verified when it arrived (signed / shared_secret / unsigned).
    "ALTER TABLE webhook_source_deliveries ADD COLUMN signature_strength TEXT",
    // Signed identify: the program's secret (encrypted) and whether browser identify calls must be signed.
    "ALTER TABLE program_guardrails ADD COLUMN identify_secret_enc TEXT",
    "ALTER TABLE program_guardrails ADD COLUMN require_signed_identify INTEGER",
    // The program's public recruiting page (JSON, plain text blocks).
    "ALTER TABLE program_guardrails ADD COLUMN landing_page_json TEXT",
    // Trademark-bidding monitoring: on/off and the brand keywords to watch (JSON array, at most 5).
    "ALTER TABLE program_guardrails ADD COLUMN trademark_monitoring INTEGER",
    "ALTER TABLE program_guardrails ADD COLUMN trademark_keywords_json TEXT",
    // 1 = the program forbids paid social ads: clicks from them (ttclid, twclid, li_fat_id, rdt_cid,
    // ScCid, epik, or a paid utm_medium with a social utm_source) send the order to review.
    "ALTER TABLE program_guardrails ADD COLUMN prohibit_paid_social_ads INTEGER",
    // Partner two-factor sign-in (authenticator app). Secrets are AES-GCM encrypted with the signing
    // secret; recovery codes are stored as SHA-256 hashes; totp_last_step blocks code replay.
    "ALTER TABLE affiliates ADD COLUMN totp_secret_enc TEXT",
    "ALTER TABLE affiliates ADD COLUMN totp_pending_secret_enc TEXT",
    "ALTER TABLE affiliates ADD COLUMN totp_enabled_at INTEGER",
    "ALTER TABLE affiliates ADD COLUMN totp_recovery_json TEXT",
    "ALTER TABLE affiliates ADD COLUMN totp_last_step INTEGER",
    // Set only by the partner's own "leave program" action (a brand pausing a partner never sets it).
    "ALTER TABLE affiliates ADD COLUMN left_program_at INTEGER",
    // Account pre-takeover review (migration 0027): portal sessions issued before `sessions_valid_after`
    // are revoked; a secret key / webhook suspended for the workspace owner's access review keeps
    // `revoked_at` / status 'disabled' set while `suspended_at` marks it as resumable.
    "ALTER TABLE affiliates ADD COLUMN sessions_valid_after INTEGER",
    "ALTER TABLE local_api_keys ADD COLUMN suspended_at INTEGER",
    "ALTER TABLE webhook_endpoints ADD COLUMN suspended_at INTEGER",
    // When repeated failures paused the endpoint: events are kept for it for a limited time from then.
    "ALTER TABLE webhook_endpoints ADD COLUMN paused_at INTEGER",
    // A withdrawal kept for review after a Slack approval couldn't confirm its ledger lock. Set only
    // by that flow ('needs_review'), cleared when the brand resolves or declines it; never derived
    // from the partner-writable note. review_reason is internal text, never shown to the partner.
    "ALTER TABLE payout_requests ADD COLUMN review_state TEXT",
    "ALTER TABLE payout_requests ADD COLUMN review_reason TEXT",
    // Kind of the saved Stripe key ("restricted" / "secret"), so settings never decrypt to label it.
    "ALTER TABLE payout_rail_configs ADD COLUMN stripe_key_kind TEXT",
    // Why an email send failed (short provider code, never content or address).
    "ALTER TABLE email_deliveries ADD COLUMN error_code TEXT",
    // The Shopify store (myshopify domain) that `shopify_discount_id` lives in. A code counts as in
    // Shopify only for that store; NULL on rows synced before this column existed.
    "ALTER TABLE coupons ADD COLUMN shopify_discount_shop TEXT",
    // The code's on/off state in that Shopify store as last synced (NULL = as created: on), and the
    // last failed attempt to change it with its retry time (migration 0022).
    "ALTER TABLE coupons ADD COLUMN shopify_synced_active INTEGER",
    "ALTER TABLE coupons ADD COLUMN shopify_sync_error TEXT",
    "ALTER TABLE coupons ADD COLUMN shopify_sync_attempts INTEGER",
    "ALTER TABLE coupons ADD COLUMN shopify_sync_next_at INTEGER",
    "ALTER TABLE coupons ADD COLUMN shopify_synced_at INTEGER",
    "CREATE INDEX IF NOT EXISTS idx_coupons_shopify_discount ON coupons(org_id, shopify_discount_shop) WHERE shopify_discount_id IS NOT NULL",
    // 1 when `shopify_discount_id` is a discount OpenFiliate created (or confirmed as its own); NULL on
    // older rows, checked in Shopify before switching (migration 0024).
    "ALTER TABLE coupons ADD COLUMN shopify_discount_owned INTEGER",
    // The code's Stripe promotion code state as last synced (NULL = as created: active), and the last
    // failed attempt to change it with its retry time (migration 0023).
    "ALTER TABLE coupons ADD COLUMN stripe_synced_active INTEGER",
    "ALTER TABLE coupons ADD COLUMN stripe_sync_error TEXT",
    "ALTER TABLE coupons ADD COLUMN stripe_sync_attempts INTEGER",
    "ALTER TABLE coupons ADD COLUMN stripe_sync_next_at INTEGER",
    "ALTER TABLE coupons ADD COLUMN stripe_synced_at INTEGER",
    // The partner's consent to get their 1099-NEC electronically (set / withdrawn in the portal; migration 0025).
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN e_delivery_consent_at INTEGER",
    "ALTER TABLE affiliate_tax_profiles ADD COLUMN e_delivery_withdrawn_at INTEGER",
  ];
  for (const sql of safeAlters) {
    await db.prepare(sql).run().catch(() => {});
  }
  // Partners who left before `left_program_at` existed: only rows whose leave is in the audit log
  // (a brand-typed pause reason that merely looks like it never counts).
  await db
    .prepare(
      `UPDATE affiliates SET left_program_at = COALESCE(paused_at, created_at)
       WHERE left_program_at IS NULL AND status = 'paused' AND rejection_reason LIKE 'Partner left the program%'
         AND EXISTS (SELECT 1 FROM audit_logs l WHERE l.org_id = affiliates.org_id AND l.target_id = affiliates.id AND l.action = 'affiliate.left_program' AND l.actor_type = 'affiliate')`,
    )
    .run()
    .catch(() => {});
  // Withdrawals kept for review before `review_state` existed (the marker used to live in the note):
  // trust only the Slack flow's own audit entry, never the partner-writable note.
  await db
    .prepare(
      `UPDATE payout_requests SET review_state = 'needs_review',
         review_reason = COALESCE(review_reason, 'Slack approval could not confirm its ledger lock (recorded before review_state existed).')
       WHERE review_state IS NULL AND status = 'locked_in_batch'
         AND EXISTS (SELECT 1 FROM audit_logs l WHERE l.org_id = payout_requests.org_id AND l.target_id = payout_requests.id
                     AND l.action = 'payout_request.needs_review' AND l.actor_id = 'slack_bot' AND l.actor_type = 'system_workflow'
                     -- the same lock attempt: a request resolved and later locked again normally isn't re-flagged
                     AND json_extract(l.diff_json, '$.batchId') = payout_requests.batch_id)`,
    )
    .run()
    .catch(() => {});
  // Email-check and Creator Passport claim emails carry a working one-time link; bodies logged
  // before they were withheld are scrubbed (same as migration 0013).
  await db
    .prepare(
      `UPDATE email_deliveries SET html_body = '[Not stored: this email contains a one-time link.]', text_body = '[Not stored: this email contains a one-time link.]'
       WHERE template IN ('partner.email_verification', 'creator.claim_verification') AND text_body != '[Not stored: this email contains a one-time link.]'`,
    )
    .run()
    .catch(() => {});
  // Withdrawal requests keep a masked destination only; rows from before that are masked in place
  // (same as migration 0016). Already-masked and redacted rows are left alone.
  await db
    .prepare(
      `UPDATE payout_requests
       SET destination_summary = CASE
           WHEN instr(destination_summary, '@') > 1 THEN
             (CASE payout_rail WHEN 'paypal' THEN 'PayPal ' WHEN 'wise' THEN 'Wise ' ELSE 'Email ' END)
             || substr(destination_summary, 1, 1) || '•••' || substr(destination_summary, instr(destination_summary, '@'))
           WHEN length(destination_summary) <= 6 THEN '••••'
           WHEN payout_rail = 'crypto_usdc' THEN 'USDC …' || substr(destination_summary, -4)
           WHEN payout_rail IN ('ach', 'wire') THEN 'Bank •••• ' || substr(destination_summary, -4)
           WHEN payout_rail = 'stripe_customer_credit' THEN 'Stripe credit •••• ' || substr(destination_summary, -4)
           WHEN payout_rail = 'stripe_connect' THEN 'Stripe •••• ' || substr(destination_summary, -4)
           WHEN payout_rail = 'wise' THEN 'Wise •••• ' || substr(destination_summary, -4)
           ELSE 'Account •••• ' || substr(destination_summary, -4)
         END
       WHERE destination_summary IS NOT NULL AND destination_summary != '' AND destination_summary != '[Redacted]'
         AND instr(destination_summary, '•') = 0 AND instr(destination_summary, '…') = 0`,
    )
    .run()
    .catch(() => {});

  // What each table looks like now, read once: every lookup in sqlite_master reads all of it.
  const tableSql = new Map(
    (
      await db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")
        .all<{ name: string; sql: string | null }>()
        .catch(() => ({ results: [] as Array<{ name: string; sql: string | null }> }))
    ).results.map((t) => [t.name, t.sql ?? ""] as const),
  );

  // Upgrade legacy payout_batches CHECK constraint if missing 'self_managed_api'
  const pbSql = tableSql.get("payout_batches");
  if (pbSql && !pbSql.includes("self_managed_api")) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS payout_batches_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id),
          env_mode TEXT NOT NULL DEFAULT 'live',
          currency TEXT NOT NULL,
          execution_mode TEXT NOT NULL CHECK (execution_mode IN ('manual_export', 'cloud_auto_payout', 'self_managed_api')),
          status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'awaiting_funding', 'processing', 'completed', 'failed', 'canceled')),
          affiliate_count INTEGER NOT NULL,
          total_amount_minor INTEGER NOT NULL,
          merchant_stripe_invoice_id TEXT,
          export_csv_r2_key TEXT,
          created_by_user_id TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER,
          processing_started_at INTEGER
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO payout_batches_v2 (
             id, org_id, program_id, env_mode, currency, execution_mode, status,
             affiliate_count, total_amount_minor, merchant_stripe_invoice_id,
             export_csv_r2_key, created_by_user_id, created_at, completed_at
           ) SELECT
             id, org_id, program_id, COALESCE(env_mode, 'live'), currency, execution_mode, status,
             affiliate_count, total_amount_minor, merchant_stripe_invoice_id,
             export_csv_r2_key, created_by_user_id, created_at, completed_at
           FROM payout_batches`,
        ),
        db.prepare("DROP TABLE payout_batches"),
        db.prepare("ALTER TABLE payout_batches_v2 RENAME TO payout_batches"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy milestone_bonus_awards if still constrained by UNIQUE(bonus_id, affiliate_id) without award_period_key
  const mbaSql = tableSql.get("milestone_bonus_awards");
  if (mbaSql && /UNIQUE\s*\(\s*bonus_id\s*,\s*affiliate_id\s*\)/i.test(mbaSql)) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS milestone_bonus_awards_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL,
          bonus_id TEXT NOT NULL REFERENCES milestone_bonuses(id) ON DELETE CASCADE,
          affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
          commission_id TEXT NOT NULL REFERENCES commissions(id),
          award_period_key TEXT NOT NULL DEFAULT 'lifetime',
          awarded_at INTEGER NOT NULL,
          UNIQUE (bonus_id, affiliate_id, award_period_key)
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO milestone_bonus_awards_v2 (
             id, org_id, program_id, bonus_id, affiliate_id, commission_id, award_period_key, awarded_at
           ) SELECT
             id, org_id, program_id, bonus_id, affiliate_id, commission_id, COALESCE(award_period_key, 'lifetime'), awarded_at
           FROM milestone_bonus_awards`,
        ),
        db.prepare("DROP TABLE milestone_bonus_awards"),
        db.prepare("ALTER TABLE milestone_bonus_awards_v2 RENAME TO milestone_bonus_awards"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy fraud_flags CHECK constraint if missing 'voided_refunded'
  const ffSql = tableSql.get("fraud_flags");
  if (ffSql && !ffSql.includes("voided_refunded")) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS fraud_flags_v2 (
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
        )`),
        db.prepare("INSERT OR IGNORE INTO fraud_flags_v2 SELECT * FROM fraud_flags"),
        db.prepare("DROP TABLE fraud_flags"),
        db.prepare("ALTER TABLE fraud_flags_v2 RENAME TO fraud_flags"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_fraud_flags_queue ON fraud_flags(org_id, program_id, env_mode, resolution, created_at DESC)"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy billing_connectors CHECK constraint if missing 'adapty', 'woocommerce', 'polar', 'custom' or 'chargebee'
  const bcSql = tableSql.get("billing_connectors");
  if (bcSql && (!bcSql.includes("adapty") || !bcSql.includes("woocommerce") || !bcSql.includes("polar") || !bcSql.includes("'custom'") || !bcSql.includes("'chargebee'"))) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS billing_connectors_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
          provider TEXT NOT NULL CHECK (provider IN ('stripe', 'revenuecat', 'adapty', 'apple_app_store', 'google_play', 'shopify', 'woocommerce', 'paddle', 'lemonsqueezy', 'polar', 'chargebee', 'custom')),
          inbound_webhook_token TEXT NOT NULL UNIQUE,
          credentials_enc TEXT NOT NULL,
          config_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'error')),
          last_event_at INTEGER,
          created_at INTEGER NOT NULL,
          UNIQUE (org_id, program_id, provider)
        )`),
        db.prepare("INSERT OR IGNORE INTO billing_connectors_v2 SELECT * FROM billing_connectors"),
        db.prepare("DROP TABLE billing_connectors"),
        db.prepare("ALTER TABLE billing_connectors_v2 RENAME TO billing_connectors"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy referral_links CHECK constraint if missing 'safelink'
  const rlSql = tableSql.get("referral_links");
  if (rlSql && !rlSql.includes("safelink")) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS referral_links_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
          affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
          short_slug TEXT NOT NULL,
          destination_url TEXT NOT NULL,
          link_mode TEXT NOT NULL DEFAULT 'direct' CHECK (link_mode IN ('direct', 'web_to_app_bridge', 'safelink')),
          default_sub1 TEXT,
          created_at INTEGER NOT NULL,
          slug_registered_at INTEGER,
          archived_clicks INTEGER NOT NULL DEFAULT 0,
          UNIQUE (org_id, short_slug)
        )`),
        db.prepare(
          "INSERT OR IGNORE INTO referral_links_v2 (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, default_sub1, created_at, slug_registered_at, archived_clicks) SELECT id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, default_sub1, created_at, created_at, COALESCE(archived_clicks, 0) FROM referral_links",
        ),
        db.prepare("DROP TABLE referral_links"),
        db.prepare("ALTER TABLE referral_links_v2 RENAME TO referral_links"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy affiliates CHECK constraint if missing 'crypto_usdc' / 'ach' / 'stripe_customer_credit'
  const affSql = tableSql.get("affiliates");
  if (affSql && (!affSql.includes("crypto_usdc") || !affSql.includes("stripe_customer_credit"))) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS affiliates_v2 (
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
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'rejected', 'banned_fraud')),
          application_answers_json TEXT DEFAULT '{}',
          payout_method_type TEXT CHECK (payout_method_type IN ('stripe_connect', 'wise', 'paypal', 'crypto_usdc', 'ach', 'wire', 'manual', 'stripe_customer_credit')),
          payout_details_encrypted TEXT,
          payout_dest_key TEXT,
          last_portal_ip_subnet TEXT,
          accepted_terms_version INTEGER NOT NULL DEFAULT 1,
          preferred_locale TEXT DEFAULT 'en',
          preferred_coupon_code TEXT,
          rejection_reason TEXT,
          password_updated_at INTEGER,
          sessions_valid_after INTEGER,
          payout_updated_at INTEGER,
          paused_at INTEGER,
          left_program_at INTEGER,
          is_approved_agency INTEGER NOT NULL DEFAULT 0,
          email_verified_at INTEGER,
          rejected_at INTEGER,
          risk_flags_json TEXT,
          last_seen_at INTEGER,
          email_prefs_json TEXT,
          totp_secret_enc TEXT,
          totp_pending_secret_enc TEXT,
          totp_enabled_at INTEGER,
          totp_recovery_json TEXT,
          totp_last_step INTEGER,
          gdpr_redacted_at INTEGER,
          created_at INTEGER NOT NULL,
          approved_at INTEGER,
          UNIQUE (org_id, program_id, env_mode, referral_handle),
          UNIQUE (org_id, program_id, env_mode, email)
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO affiliates_v2 (
             id, org_id, program_id, env_mode, creator_passport_id, group_id, parent_affiliate_id,
             referral_handle, external_legacy_id, email, normalized_email, display_name, password_hash,
             status, application_answers_json, payout_method_type, payout_details_encrypted,
             last_portal_ip_subnet, accepted_terms_version, preferred_locale, preferred_coupon_code,
             rejection_reason, password_updated_at, sessions_valid_after, payout_updated_at, paused_at, left_program_at, is_approved_agency,
             email_verified_at, rejected_at, risk_flags_json, last_seen_at, email_prefs_json,
             totp_secret_enc, totp_pending_secret_enc, totp_enabled_at, totp_recovery_json, totp_last_step,
             gdpr_redacted_at, created_at, approved_at
           ) SELECT
             id, org_id, program_id, env_mode, creator_passport_id, group_id, parent_affiliate_id,
             referral_handle, external_legacy_id, email, normalized_email, display_name, password_hash,
             status, application_answers_json, payout_method_type, payout_details_encrypted,
             last_portal_ip_subnet, accepted_terms_version, COALESCE(preferred_locale, 'en'), preferred_coupon_code,
             rejection_reason, password_updated_at, sessions_valid_after, payout_updated_at, paused_at, left_program_at, COALESCE(is_approved_agency, 0),
             email_verified_at, rejected_at, risk_flags_json, last_seen_at, email_prefs_json,
             totp_secret_enc, totp_pending_secret_enc, totp_enabled_at, totp_recovery_json, totp_last_step,
             gdpr_redacted_at, created_at, approved_at
           FROM affiliates`,
        ),
        db.prepare("DROP TABLE affiliates"),
        db.prepare("ALTER TABLE affiliates_v2 RENAME TO affiliates"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_affiliates_program_status ON affiliates(org_id, program_id, env_mode, status)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_affiliates_parent ON affiliates(org_id, parent_affiliate_id) WHERE parent_affiliate_id IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_affiliates_norm_email ON affiliates(org_id, program_id, normalized_email)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_affiliates_legacy ON affiliates(org_id, program_id, external_legacy_id) WHERE external_legacy_id IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_affiliates_org_email_lower ON affiliates(org_id, LOWER(email))"),
        db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_affiliates_norm_email_unique ON affiliates(org_id, program_id, env_mode, normalized_email) WHERE gdpr_redacted_at IS NULL"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy customers CHECK constraint if missing 'deal_registration'
  const cusSql = tableSql.get("customers");
  if (cusSql && !cusSql.includes("deal_registration")) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS customers_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
          env_mode TEXT NOT NULL DEFAULT 'live',
          external_id TEXT NOT NULL,
          stripe_customer_id TEXT,
          apple_original_transaction_id TEXT,
          apple_app_account_token TEXT,
          client_apple_token_uuid TEXT,
          google_purchase_token_hash TEXT,
          google_obfuscated_account_id TEXT,
          normalized_email_hash TEXT,
          affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
          secondary_affiliate_id TEXT REFERENCES affiliates(id),
          attribution_method TEXT NOT NULL CHECK (attribution_method IN ('link_click', 'web_coupon', 'mobile_coupon', 'apple_offer_code', 'manual_api', 'deal_registration')),
          click_id TEXT,
          coupon_id TEXT REFERENCES coupons(id),
          sub1 TEXT,
          sub2 TEXT,
          sub3 TEXT,
          sub4 TEXT,
          sub5 TEXT,
          subscription_status TEXT NOT NULL DEFAULT 'lead' CHECK (subscription_status IN ('lead', 'trialing', 'active', 'past_due', 'canceled', 'refunded')),
          paid_invoice_count INTEGER NOT NULL DEFAULT 0,
          total_net_revenue_minor INTEGER NOT NULL DEFAULT 0,
          total_commission_minor INTEGER NOT NULL DEFAULT 0,
          trial_started_at INTEGER,
          first_paid_at INTEGER,
          churned_at INTEGER,
          attribution_blocked INTEGER NOT NULL DEFAULT 0,
          gdpr_redacted_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (org_id, program_id, env_mode, external_id)
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO customers_v2 (
             id, org_id, program_id, env_mode, external_id, stripe_customer_id,
             apple_original_transaction_id, apple_app_account_token, client_apple_token_uuid, google_purchase_token_hash, google_obfuscated_account_id,
             normalized_email_hash, affiliate_id, secondary_affiliate_id, attribution_method,
             click_id, coupon_id, sub1, sub2, sub3, sub4, sub5, subscription_status,
             paid_invoice_count, total_net_revenue_minor, total_commission_minor,
             trial_started_at, first_paid_at, churned_at, attribution_blocked, gdpr_redacted_at, created_at, updated_at
           ) SELECT
             id, org_id, program_id, env_mode, external_id, stripe_customer_id,
             apple_original_transaction_id, apple_app_account_token, client_apple_token_uuid, google_purchase_token_hash, google_obfuscated_account_id,
             normalized_email_hash, affiliate_id, secondary_affiliate_id, attribution_method,
             click_id, coupon_id, sub1, sub2, sub3, sub4, sub5, subscription_status,
             paid_invoice_count, total_net_revenue_minor, total_commission_minor,
             trial_started_at, first_paid_at, churned_at, COALESCE(attribution_blocked, 0), gdpr_redacted_at, created_at, updated_at
           FROM customers`,
        ),
        db.prepare("DROP TABLE customers"),
        db.prepare("ALTER TABLE customers_v2 RENAME TO customers"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_affiliate ON customers(org_id, affiliate_id, subscription_status)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_secondary_aff ON customers(org_id, secondary_affiliate_id) WHERE secondary_affiliate_id IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_stripe ON customers(org_id, program_id, stripe_customer_id) WHERE stripe_customer_id IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_apple_tx ON customers(org_id, program_id, apple_original_transaction_id) WHERE apple_original_transaction_id IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_apple_token ON customers(org_id, program_id, apple_app_account_token) WHERE apple_app_account_token IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_client_apple_token ON customers(org_id, program_id, client_apple_token_uuid) WHERE client_apple_token_uuid IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_google_obf ON customers(org_id, program_id, google_obfuscated_account_id) WHERE google_obfuscated_account_id IS NOT NULL"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_customers_email_hash ON customers(org_id, program_id, env_mode, normalized_email_hash) WHERE normalized_email_hash IS NOT NULL"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy affiliate_balances_projection to composite PRIMARY KEY (affiliate_id, env_mode)
  const abpSql = tableSql.get("affiliate_balances_projection");
  if (abpSql && /affiliate_id\s+TEXT\s+NOT\s+NULL\s+PRIMARY\s+KEY/i.test(abpSql)) {
    await db
      .batch([
        db.prepare(`CREATE TABLE IF NOT EXISTS affiliate_balances_projection_v2 (
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL,
          env_mode TEXT NOT NULL DEFAULT 'live',
          affiliate_id TEXT NOT NULL,
          currency TEXT NOT NULL,
          pending_minor INTEGER NOT NULL DEFAULT 0,
          payable_minor INTEGER NOT NULL DEFAULT 0,
          locked_minor INTEGER NOT NULL DEFAULT 0,
          lifetime_paid_minor INTEGER NOT NULL DEFAULT 0,
          last_ledger_seq INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (affiliate_id, env_mode)
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO affiliate_balances_projection_v2 (
             org_id, program_id, env_mode, affiliate_id, currency, pending_minor,
             payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at
           ) SELECT
             org_id, program_id, COALESCE(env_mode, 'live'), affiliate_id, currency, pending_minor,
             payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at
           FROM affiliate_balances_projection`,
        ),
        db.prepare("DROP TABLE affiliate_balances_projection"),
        db.prepare("ALTER TABLE affiliate_balances_projection_v2 RENAME TO affiliate_balances_projection"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy payout_requests CHECK constraint if missing 'canceled'
  const prSql = tableSql.get("payout_requests");
  if (prSql && !prSql.includes("'canceled'")) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS payout_requests_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
          affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
          currency TEXT NOT NULL DEFAULT 'USD',
          requested_amount_minor INTEGER NOT NULL,
          payout_rail TEXT NOT NULL DEFAULT 'stripe_connect',
          destination_summary TEXT,
          tax_verified_snapshot INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'locked_in_batch', 'settled', 'held_missing_tax', 'failed_unlocked', 'rejected', 'canceled')),
          batch_id TEXT,
          payout_item_id TEXT,
          external_transfer_id TEXT,
          invoice_number TEXT NOT NULL,
          note TEXT,
          requested_at INTEGER NOT NULL,
          processed_at INTEGER,
          review_state TEXT,
          review_reason TEXT
        )`),
        // review_state / review_reason were added by the ALTERs above, so they are copied too.
        db.prepare(
          `INSERT OR IGNORE INTO payout_requests_v2 (
             id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail,
             destination_summary, tax_verified_snapshot, status, batch_id, payout_item_id,
             external_transfer_id, invoice_number, note, requested_at, processed_at, review_state, review_reason
           ) SELECT
             id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail,
             destination_summary, tax_verified_snapshot, status, batch_id, payout_item_id,
             external_transfer_id, invoice_number, note, requested_at, processed_at, review_state, review_reason
           FROM payout_requests`,
        ),
        db.prepare("DROP TABLE payout_requests"),
        db.prepare("ALTER TABLE payout_requests_v2 RENAME TO payout_requests"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_payout_requests_prog ON payout_requests(org_id, program_id, status, requested_at DESC)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_payout_requests_aff ON payout_requests(affiliate_id, requested_at DESC)"),
        db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_requests_one_open ON payout_requests(org_id, program_id, affiliate_id) WHERE status IN ('requested', 'locked_in_batch')"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }
  // A review marker never outlives the locked_in_batch state it was set in: once a request leaves it
  // (by any path), a later normal approval can't inherit a stale "needs review" and be resolved.
  // Created after the rebuild above (dropping the table drops its triggers).
  await db
    .prepare(
      `CREATE TRIGGER IF NOT EXISTS trg_payout_requests_clear_review AFTER UPDATE OF status ON payout_requests
       WHEN NEW.status <> 'locked_in_batch' AND (NEW.review_state IS NOT NULL OR NEW.review_reason IS NOT NULL)
       BEGIN UPDATE payout_requests SET review_state = NULL, review_reason = NULL WHERE id = NEW.id; END`,
    )
    .run()
    .catch(() => {});

  // Upgrade legacy deal_registrations table losslessly if missing normalized_email_hash or 'submitted' status
  const drSql = tableSql.get("deal_registrations");
  if (drSql && (!drSql.includes("normalized_email_hash") || !drSql.includes("submitted"))) {
    const hashColExpr =
      drSql.includes("normalized_email_hash") && drSql.includes("normalized_prospect_email")
        ? "COALESCE(NULLIF(normalized_email_hash, ''), NULLIF(normalized_prospect_email, ''), prospect_email)"
        : drSql.includes("normalized_email_hash")
          ? "COALESCE(NULLIF(normalized_email_hash, ''), prospect_email)"
          : drSql.includes("normalized_prospect_email")
            ? "COALESCE(NULLIF(normalized_prospect_email, ''), prospect_email)"
            : "prospect_email";
    const updatedColExpr = drSql.includes("updated_at") ? "COALESCE(updated_at, created_at)" : "created_at";
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS deal_registrations_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
          env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
          affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
          prospect_email TEXT NOT NULL,
          normalized_email_hash TEXT NOT NULL,
          prospect_domain TEXT,
          company_name TEXT NOT NULL,
          contact_name TEXT,
          estimated_value_minor INTEGER NOT NULL DEFAULT 0,
          currency TEXT NOT NULL DEFAULT 'USD',
          notes TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'pending', 'approved', 'rejected', 'converted', 'expired')),
          reviewer_note TEXT,
          converted_customer_id TEXT,
          expires_at INTEGER NOT NULL,
          gdpr_redacted_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 0,
          reviewed_at INTEGER
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO deal_registrations_v2 (
             id, org_id, program_id, env_mode, affiliate_id, prospect_email, normalized_email_hash,
             prospect_domain, company_name, contact_name, estimated_value_minor, currency, notes,
             status, reviewer_note, converted_customer_id, expires_at, gdpr_redacted_at, created_at, updated_at, reviewed_at
           ) SELECT
             id, org_id, program_id, COALESCE(env_mode, 'live'), affiliate_id, prospect_email, ${hashColExpr},
             prospect_domain, company_name, contact_name, COALESCE(estimated_value_minor, 0), COALESCE(currency, 'USD'), COALESCE(notes, ''),
             status, reviewer_note, converted_customer_id, expires_at, gdpr_redacted_at, created_at, ${updatedColExpr}, reviewed_at
           FROM deal_registrations`,
        ),
        db.prepare("DROP TABLE deal_registrations"),
        db.prepare("ALTER TABLE deal_registrations_v2 RENAME TO deal_registrations"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_deal_regs_prog ON deal_registrations(org_id, program_id, env_mode, status, created_at DESC)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_deal_regs_email ON deal_registrations(org_id, program_id, env_mode, normalized_email_hash)"),
        db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_regs_active_prospect ON deal_registrations(org_id, program_id, env_mode, normalized_email_hash) WHERE status IN ('submitted', 'pending', 'approved')"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Ensure any migrated plaintext emails in deal_registrations.normalized_email_hash are SHA-256 hashed
  const unhashedDeals = await db
    .prepare("SELECT id, normalized_email_hash FROM deal_registrations WHERE normalized_email_hash LIKE '%@%'")
    .all<{ id: string; normalized_email_hash: string }>()
    .catch(() => ({ results: [] as Array<{ id: string; normalized_email_hash: string }> }));
  for (const dr of unhashedDeals.results ?? []) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(normalizeEmail(dr.normalized_email_hash)),
    );
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    await db
      .prepare("UPDATE deal_registrations SET normalized_email_hash = ? WHERE id = ?")
      .bind(hex, dr.id)
      .run()
      .catch(() => {});
  }

  if (indexStmts.length > 0) {
    await db.batch(indexStmts);
  }

  // Upgrade legacy affiliate_tax_profiles CHECK constraint if missing 'DAC7' (preserving llc_tax_classification & all columns)
  const atpSql = tableSql.get("affiliate_tax_profiles");
  if (atpSql && !atpSql.includes("DAC7")) {
    const atpInfo = await db
      .prepare("PRAGMA table_info(affiliate_tax_profiles)")
      .all<{ name: string }>()
      .catch(() => ({ results: [] as Array<{ name: string }> }));
    const atpCols = new Set((atpInfo.results ?? []).map((c) => c.name));
    const colOrNull = (col: string) => (atpCols.size === 0 || atpCols.has(col) ? col : "NULL");
    const colOrDefault = (col: string, defSql: string) =>
      atpCols.size === 0 || atpCols.has(col) ? `COALESCE(${col}, ${defSql})` : defSql;

    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS affiliate_tax_profiles_v2 (
          affiliate_id TEXT PRIMARY KEY REFERENCES affiliates(id) ON DELETE CASCADE,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
          legal_name TEXT NOT NULL,
          entity_type TEXT NOT NULL DEFAULT 'individual' CHECK (entity_type IN ('individual', 'corporation', 'llc', 'partnership')),
          country_code TEXT NOT NULL DEFAULT 'US',
          tax_form_type TEXT NOT NULL CHECK (tax_form_type IN ('W9', 'W8BEN', 'W8BENE', 'DAC7')),
          tin_last4 TEXT NOT NULL,
          tin_encrypted TEXT,
          tin_issuing_country TEXT,
          vat_id TEXT,
          birth_date TEXT,
          business_reg_number TEXT,
          permanent_establishment_countries_json TEXT DEFAULT '[]',
          backup_withholding_bps INTEGER NOT NULL DEFAULT 0,
          llc_tax_classification TEXT,
          address_line TEXT DEFAULT '',
          electronic_signature TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'verified' CHECK (status IN ('unsubmitted', 'pending_review', 'verified', 'rejected')),
          review_note TEXT,
          expires_at INTEGER,
          signed_at INTEGER NOT NULL,
          verified_at INTEGER,
          e_delivery_consent_at INTEGER,
          e_delivery_withdrawn_at INTEGER
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO affiliate_tax_profiles_v2 (
             affiliate_id, org_id, program_id, legal_name, entity_type, country_code, tax_form_type,
             tin_last4, tin_encrypted, tin_issuing_country, vat_id, birth_date, business_reg_number,
             permanent_establishment_countries_json, backup_withholding_bps, llc_tax_classification,
             address_line, electronic_signature, status, review_note, expires_at, signed_at, verified_at,
             e_delivery_consent_at, e_delivery_withdrawn_at
           ) SELECT
             affiliate_id, org_id, program_id, legal_name, entity_type, country_code, tax_form_type,
             tin_last4, ${colOrNull("tin_encrypted")}, ${colOrNull("tin_issuing_country")}, ${colOrNull("vat_id")},
             ${colOrNull("birth_date")}, ${colOrNull("business_reg_number")},
             ${colOrDefault("permanent_establishment_countries_json", "'[]'")},
             ${colOrDefault("backup_withholding_bps", "0")},
             ${colOrNull("llc_tax_classification")},
             address_line, electronic_signature, status, ${colOrNull("review_note")}, ${colOrNull("expires_at")},
             signed_at, verified_at, ${colOrNull("e_delivery_consent_at")}, ${colOrNull("e_delivery_withdrawn_at")}
           FROM affiliate_tax_profiles`,
        ),
        db.prepare("DROP TABLE affiliate_tax_profiles"),
        db.prepare("ALTER TABLE affiliate_tax_profiles_v2 RENAME TO affiliate_tax_profiles"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_tax_profiles_prog_status ON affiliate_tax_profiles(org_id, program_id, status)"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy payout_webhook_events from global event_id PK to tenant-scoped PRIMARY KEY (org_id, provider, event_id)
  const pweSql = tableSql.get("payout_webhook_events");
  if (pweSql && !/PRIMARY\s+KEY\s*\(\s*org_id\s*,\s*provider\s*,\s*event_id\s*\)/i.test(pweSql)) {
    await db
      .batch([
        db.prepare(`CREATE TABLE IF NOT EXISTS payout_webhook_events_v2 (
          event_id TEXT NOT NULL,
          org_id TEXT NOT NULL,
          program_id TEXT,
          provider TEXT NOT NULL,
          payout_item_id TEXT,
          event_type TEXT NOT NULL,
          status_applied TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          processed_at INTEGER NOT NULL,
          PRIMARY KEY (org_id, provider, event_id)
        )`),
        db.prepare(
          `INSERT OR IGNORE INTO payout_webhook_events_v2 (
             event_id, org_id, program_id, provider, payout_item_id,
             event_type, status_applied, payload_json, processed_at
           ) SELECT
             event_id, COALESCE(NULLIF(org_id, ''), 'org_default'), program_id,
             COALESCE(NULLIF(provider, ''), 'unknown'), payout_item_id,
             event_type, status_applied, payload_json, processed_at
           FROM payout_webhook_events`,
        ),
        db.prepare("DROP TABLE payout_webhook_events"),
        db.prepare("ALTER TABLE payout_webhook_events_v2 RENAME TO payout_webhook_events"),
        db.prepare(
          "CREATE INDEX IF NOT EXISTS idx_payout_webhook_events_item ON payout_webhook_events(org_id, payout_item_id) WHERE payout_item_id IS NOT NULL",
        ),
      ])
      .catch(() => {});
  }

  // Upgrade legacy migration_imports CHECK constraint if missing 'lemonsqueezy'
  const miSql = tableSql.get("migration_imports");
  if (miSql && !miSql.includes("lemonsqueezy")) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS migration_imports_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id),
          source_platform TEXT NOT NULL CHECK (source_platform IN ('tapfiliate', 'rewardful', 'firstpromoter', 'tolt', 'dub', 'lemonsqueezy', 'polar', 'stripe', 'partnerstack', 'csv', 'oss_bundle')),
          r2_source_key TEXT,
          status TEXT NOT NULL CHECK (status IN ('validating', 'running', 'completed', 'failed')),
          stats_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          completed_at INTEGER
        )`),
        db.prepare(
          `INSERT INTO migration_imports_v2 (
             id, org_id, program_id, source_platform, r2_source_key, status, stats_json, created_at, completed_at
           ) SELECT
             id, org_id, program_id, source_platform, r2_source_key, status, stats_json, created_at, completed_at
           FROM migration_imports`,
        ),
        db.prepare("DROP TABLE migration_imports"),
        db.prepare("ALTER TABLE migration_imports_v2 RENAME TO migration_imports"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  // Upgrade legacy admin_users CHECK constraint if missing 'viewer'
  const auSql = tableSql.get("admin_users");
  if (auSql && !auSql.includes("'viewer'")) {
    await db
      .batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS admin_users_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL DEFAULT 'org_default',
          email TEXT NOT NULL UNIQUE,
          full_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'partner_manager', 'finance', 'developer', 'viewer')),
          password_updated_at INTEGER,
          session_version INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          last_login_at INTEGER
        )`),
        db.prepare(
          `INSERT INTO admin_users_v2 (
             id, org_id, email, full_name, password_hash, role, password_updated_at, session_version, created_at, last_login_at
           ) SELECT
             id, org_id, email, full_name, password_hash, role, password_updated_at, COALESCE(session_version, 1), created_at, last_login_at
           FROM admin_users`,
        ),
        db.prepare("DROP TABLE admin_users"),
        db.prepare("ALTER TABLE admin_users_v2 RENAME TO admin_users"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ])
      .catch(() => {});
  }

  if (db && typeof db === "object") {
    const convSql = tableSql.get("conversions");
    if (convSql && !convSql.includes("'lead'")) {
      await db.batch([
        db.prepare("PRAGMA defer_foreign_keys = ON"),
        db.prepare(`CREATE TABLE IF NOT EXISTS conversions_v2 (
          id TEXT PRIMARY KEY,
          org_id TEXT NOT NULL,
          program_id TEXT NOT NULL REFERENCES programs(id),
          env_mode TEXT NOT NULL DEFAULT 'live',
          external_event_id TEXT NOT NULL,
          external_order_id TEXT NOT NULL,
          alternate_order_id TEXT,
          customer_id TEXT NOT NULL REFERENCES customers(id),
          affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
          coupon_id TEXT REFERENCES coupons(id),
          channel TEXT NOT NULL CHECK (channel IN ('web', 'ios', 'android', 'api')),
          event_kind TEXT NOT NULL CHECK (event_kind IN ('initial', 'renewal', 'one_time', 'upgrade', 'downgrade', 'lead')),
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
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'flagged_hold', 'approved', 'partially_refunded', 'voided', 'clawed_back', 'rejected')),
          risk_score INTEGER NOT NULL DEFAULT 0,
          risk_reasons_json TEXT DEFAULT '[]',
          matures_at INTEGER NOT NULL,
          approved_at INTEGER,
          created_at INTEGER NOT NULL,
          click_id TEXT,
          click_evidence_json TEXT,
          UNIQUE (org_id, program_id, env_mode, external_event_id)
        )`),
        db.prepare(
          `INSERT INTO conversions_v2 (
             id, org_id, program_id, env_mode, external_event_id, external_order_id, alternate_order_id,
             customer_id, affiliate_id, coupon_id, channel, event_kind, sku_code,
             original_currency, original_gross_minor, base_currency, fx_rate_micros,
             gross_amount_minor, tax_amount_minor, store_fee_amount_minor, net_basis_amount_minor,
             refunded_amount_minor, status, risk_score, risk_reasons_json,
             matures_at, approved_at, created_at, click_id, click_evidence_json
           ) SELECT
             id, org_id, program_id, COALESCE(env_mode, 'live'), external_event_id, external_order_id, alternate_order_id,
             customer_id, affiliate_id, coupon_id, channel, event_kind, sku_code,
             original_currency, original_gross_minor, base_currency, COALESCE(fx_rate_micros, 1000000),
             gross_amount_minor, COALESCE(tax_amount_minor, 0), COALESCE(store_fee_amount_minor, 0), net_basis_amount_minor,
             COALESCE(refunded_amount_minor, 0), status, COALESCE(risk_score, 0), COALESCE(risk_reasons_json, '[]'),
             matures_at, approved_at, created_at, click_id, click_evidence_json
           FROM conversions`,
        ),
        db.prepare("DROP TABLE conversions"),
        db.prepare("ALTER TABLE conversions_v2 RENAME TO conversions"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_conversions_maturation ON conversions(org_id, program_id, env_mode, status, matures_at)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_conversions_affiliate ON conversions(org_id, affiliate_id, created_at DESC)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_conversions_order ON conversions(org_id, program_id, external_order_id)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_conversions_env_order ON conversions(org_id, program_id, env_mode, external_order_id)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_conversions_alt_order ON conversions(org_id, program_id, env_mode, alternate_order_id) WHERE alternate_order_id IS NOT NULL"),
        db.prepare("PRAGMA defer_foreign_keys = OFF"),
      ]);
    }
    // A deleted short link's slug stays reserved: traffic still arriving on it must never land on
    // another partner. The triggers cover every way a link is created or renamed.
    await db
      .batch([
        db.prepare(
          "CREATE TABLE IF NOT EXISTS retired_short_slugs (org_id TEXT NOT NULL, short_slug TEXT NOT NULL, retired_at INTEGER NOT NULL, link_created_at INTEGER, PRIMARY KEY (org_id, short_slug))",
        ),
        db.prepare(
          "CREATE TRIGGER IF NOT EXISTS trg_referral_links_retired_slug_insert BEFORE INSERT ON referral_links WHEN EXISTS (SELECT 1 FROM retired_short_slugs r WHERE r.org_id = NEW.org_id AND r.short_slug = NEW.short_slug) BEGIN SELECT RAISE(ABORT, 'slug_retired'); END",
        ),
        db.prepare(
          "CREATE TRIGGER IF NOT EXISTS trg_referral_links_retired_slug_update BEFORE UPDATE OF short_slug ON referral_links WHEN EXISTS (SELECT 1 FROM retired_short_slugs r WHERE r.org_id = NEW.org_id AND r.short_slug = NEW.short_slug) BEGIN SELECT RAISE(ABORT, 'slug_retired'); END",
        ),
      ])
      .catch(() => {});
    // When the retired link was created: on the shared short domain a retirement only hides the
    // links registered after it (the first registrant retired the slug), never an older link of
    // another workspace. Separate statement: on databases that already have it, it fails harmlessly.
    await db
      .prepare("ALTER TABLE retired_short_slugs ADD COLUMN link_created_at INTEGER")
      .run()
      .catch(() => {});
    // When a tombstone stops counting (NULL = never). Only a deleted workspace's tombstones on the
    // shared short domain expire (after 90 days); links a brand or partner deleted stay retired.
    await db
      .prepare("ALTER TABLE retired_short_slugs ADD COLUMN expires_at INTEGER")
      .run()
      .catch(() => {});
    // When a link took its current slug: set on create and on every rename. The shared short
    // domain's first-registrant rule and the retirement rule compare this, never created_at, so
    // renaming an old link to someone else's slug can't make it the "first" registrant.
    await db
      .prepare("ALTER TABLE referral_links ADD COLUMN slug_registered_at INTEGER")
      .run()
      .catch(() => {});
    await db
      .batch([
        db.prepare("UPDATE referral_links SET slug_registered_at = created_at WHERE slug_registered_at IS NULL"),
        // Every create path (API, portal, integrations) gets it without each insert naming it.
        db.prepare(
          "CREATE TRIGGER IF NOT EXISTS trg_referral_links_slug_registered_insert AFTER INSERT ON referral_links WHEN NEW.slug_registered_at IS NULL BEGIN UPDATE referral_links SET slug_registered_at = NEW.created_at WHERE id = NEW.id; END",
        ),
        // A rename that doesn't set it explicitly still records when the new slug was taken.
        db.prepare(
          "CREATE TRIGGER IF NOT EXISTS trg_referral_links_slug_registered_rename AFTER UPDATE OF short_slug ON referral_links WHEN NEW.short_slug IS NOT OLD.short_slug AND NEW.slug_registered_at IS OLD.slug_registered_at BEGIN UPDATE referral_links SET slug_registered_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE id = NEW.id; END",
        ),
      ])
      .catch(() => {});
    // Partners paid to the same account are found by a keyed hash of it (OpenFiliateService.indexPayoutDestinations
    // fills it in). The trigger clears it whenever the payout details change, whoever changes them.
    await db
      .prepare("ALTER TABLE affiliates ADD COLUMN payout_dest_key TEXT")
      .run()
      .catch(() => {});
    await db
      .prepare(
        "CREATE TRIGGER IF NOT EXISTS trg_affiliates_payout_key_reset AFTER UPDATE OF payout_details_encrypted ON affiliates WHEN NEW.payout_details_encrypted IS NOT OLD.payout_details_encrypted BEGIN UPDATE affiliates SET payout_dest_key = NULL WHERE id = NEW.id; END",
      )
      .run()
      .catch(() => {});
    // When an automation last ran, and what stood in the way (null when it worked). Why a commission was taken back
    // or reduced (`CommissionReversalCode`), with the note a person wrote for the partner.
    for (const column of [
      "automation_triggers ADD COLUMN last_run_at INTEGER",
      "automation_triggers ADD COLUMN last_problem TEXT",
      "commissions ADD COLUMN reversal_code TEXT",
      "commissions ADD COLUMN reversal_note TEXT",
      // Which program an email was about, so each brand's page lists its own.
      "email_deliveries ADD COLUMN program_id TEXT",
    ]) {
      await db
        .prepare(`ALTER TABLE ${column}`)
        .run()
        .catch(() => {});
    }
    // Last, so an index lost to a table rebuild above is created again and the replaced ones really go.
    await applyIndexStatements(db, [
      ...DATA_PLANE_DDL_STATEMENTS.filter((sql) => /^\s*CREATE\s+(UNIQUE\s+)?INDEX/i.test(sql)),
      ...DATA_PLANE_LOOKUP_INDEXES,
      ...DATA_PLANE_RETIRED_INDEXES.map((name) => `DROP INDEX IF EXISTS ${name}`),
    ]);
    // This process carries on with what it has; the next one starts the upgrade again.
    initializedDataPlaneDbs.add(target);
    const failed = failure();
    if (failed) {
      console.warn("[schema] upgrade incomplete, it will be repeated", failed);
      return;
    }
    // Record the schema this code produced so later cold starts can skip the migration.
    await db
      .batch([
        db.prepare(
          "CREATE TABLE IF NOT EXISTS data_plane_schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)",
        ),
        db
          .prepare(
            "INSERT INTO data_plane_schema_meta (key, value, updated_at) VALUES ('fingerprint', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
          )
          .bind(dataPlaneSchemaVersion, Date.now()),
      ])
      .catch(() => {});
  }
}
