export interface ProgramRow {
  id: string;
  org_id: string;
  slug: string;
  name: string;
  status: "draft" | "active" | "paused" | "archived";
  currency: string;
  primary_landing_url: string;
  ios_app_store_url: string | null;
  android_play_store_url: string | null;
  /** In-app offers shown for every partner's code that has none of its own. */
  mobile_offering_key?: string | null;
  /** 1: no short links, only links to the program's own site. */
  site_links_only?: number;
  apple_offer_identifier?: string | null;
  google_play_offer_id?: string | null;
  cookie_window_days: number;
  hold_window_days: number;
  min_payout_minor: number;
  auto_approve_affiliates: number;
  attribution_model: "last_touch" | "first_touch";
  coupon_vs_click_priority: "coupon_wins" | "click_wins" | "split_50_50";
  commission_basis: "net_proceeds" | "net_excl_tax" | "gross";
  allow_house_promo_stacking: number;
  mlm_enabled: number;
  mlm_tier2_mode: "revenue_bps" | "commission_share_bps" | null;
  mlm_tier2_rate_bps: number;
  allow_reattribution_after_churn_days?: number | null;
  post_termination_sunset_days?: number | null;
  /** One-time purchases (credit packs, add-ons): "as_payment" (NULL), "first_purchase_only" or "exclude". */
  one_time_purchase_policy?: string | null;
  /** Days from referral to the customer's first payment; NULL = no limit. */
  first_purchase_window_days?: number | null;
  /** Refunds: "always" (NULL), "until_paid" or "within_days" (with refund_clawback_days). */
  refund_clawback_policy?: string | null;
  refund_clawback_days?: number | null;
  /** NULL/"auto", "first_sale" or "all": which sales wait for the brand's approval. */
  commission_review?: string | null;
  custom_domain?: string | null;
  auto_coupon_template: string | null;
  branding_json: string;
  terms_version: number;
  terms_markdown: string | null;
  created_at: number;
  updated_at: number;
}

export interface CommissionRuleRow {
  id: string;
  org_id: string;
  program_id: string;
  scope_type: "program_default" | "group" | "sku" | "affiliate_override";
  scope_target_id: string | null;
  priority: number;
  calc_type: "percentage" | "flat" | "hybrid";
  initial_rate_bps: number;
  renewal_rate_bps: number | null;
  flat_amount_minor: number;
  recurrence_mode: "one_time" | "recurring_capped" | "recurring_lifetime";
  max_recurring_payments: number | null;
  max_recurring_days: number | null;
  max_commission_per_customer_minor: number | null;
  country_codes_json?: string | null;
  later_rate_bps?: number | null;
  later_rate_after_days?: number | null;
  min_customer_revenue_minor?: number | null;
  max_commission_per_partner_minor?: number | null;
  active: number;
  created_at: number;
}

export interface AffiliateRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: "live" | "test";
  creator_passport_id: string | null;
  group_id: string | null;
  parent_affiliate_id: string | null;
  referral_handle: string;
  external_legacy_id: string | null;
  email: string;
  normalized_email: string;
  display_name: string;
  password_hash: string | null;
  status: "pending" | "active" | "paused" | "rejected" | "banned_fraud";
  application_answers_json: string;
  payout_method_type: "stripe_connect" | "wise" | "paypal" | "crypto_usdc" | "ach" | "wire" | "manual" | "stripe_customer_credit" | null;
  payout_details_encrypted: string | null;
  last_portal_ip_subnet: string | null;
  accepted_terms_version: number;
  /** Partner email settings: category switches plus an optional `earningsMinMinor`. */
  email_prefs_json?: string | null;
  /** Partner two-factor sign-in: encrypted authenticator secret (set once enabled) and state. */
  totp_secret_enc?: string | null;
  totp_pending_secret_enc?: string | null;
  totp_enabled_at?: number | null;
  totp_recovery_json?: string | null;
  totp_last_step?: number | null;
  preferred_locale?: string | null;
  rejected_at?: number | null;
  risk_flags_json?: string | null;
  last_seen_at?: number | null;
  preferred_coupon_code?: string | null;
  rejection_reason?: string | null;
  password_updated_at?: number | null;
  /** Portal sessions issued before this moment are revoked (see `portalSessionRevoked`). */
  sessions_valid_after?: number | null;
  email_verified_at?: number | null;
  payout_updated_at?: number | null;
  paused_at?: number | null;
  /** Set only by the partner's own "leave program" action. */
  left_program_at?: number | null;
  is_approved_agency?: number;
  gdpr_redacted_at: number | null;
  created_at: number;
  approved_at: number | null;
}

export interface CouponRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: "live" | "test";
  affiliate_id: string;
  code: string;
  status: "active" | "paused" | "rotated_leaked" | "expired";
  buyer_discount_label: string | null;
  commission_override_bps: number | null;
  max_redemptions: number | null;
  redeemed_count: number;
  new_customers_only: number;
  is_safelink?: number;
  parent_coupon_id?: string | null;
  stripe_promotion_code_id: string | null;
  shopify_discount_id: string | null;
  /** Shopify store (myshopify domain) `shopify_discount_id` was created in; NULL on older rows. */
  shopify_discount_shop?: string | null;
  /** 1 when that discount was created by OpenFiliate (or confirmed as its own); NULL on older rows. */
  shopify_discount_owned?: number | null;
  /** Whether the code is switched on in its Shopify store as last synced (1/0); NULL = as created (on). */
  shopify_synced_active?: number | null;
  /** Why the last attempt to switch the code on/off in Shopify failed; NULL when in sync. */
  shopify_sync_error?: string | null;
  shopify_sync_attempts?: number | null;
  /** Earliest time (epoch ms) the scheduled pass retries a failed switch. */
  shopify_sync_next_at?: number | null;
  shopify_synced_at?: number | null;
  /** Whether the Stripe promotion code is active as last synced (1/0); NULL = as created (active). */
  stripe_synced_active?: number | null;
  /** Why the last attempt to switch the Stripe promotion code on/off failed; NULL when in sync. */
  stripe_sync_error?: string | null;
  stripe_sync_attempts?: number | null;
  /** Earliest time (epoch ms) the scheduled pass retries a failed switch. */
  stripe_sync_next_at?: number | null;
  stripe_synced_at?: number | null;
  apple_offer_identifier: string | null;
  google_play_offer_id: string | null;
  mobile_offering_key: string | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface CustomerRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: "live" | "test";
  external_id: string;
  stripe_customer_id: string | null;
  apple_original_transaction_id: string | null;
  apple_app_account_token: string | null;
  client_apple_token_uuid?: string | null;
  google_purchase_token_hash: string | null;
  google_obfuscated_account_id?: string | null;
  normalized_email_hash: string | null;
  affiliate_id: string;
  secondary_affiliate_id?: string | null;
  attribution_method: "link_click" | "web_coupon" | "mobile_coupon" | "apple_offer_code" | "manual_api" | "deal_registration";
  click_id: string | null;
  coupon_id: string | null;
  sub1: string | null;
  sub2?: string | null;
  sub3?: string | null;
  sub4?: string | null;
  sub5?: string | null;
  subscription_status: "lead" | "trialing" | "active" | "past_due" | "canceled" | "refunded";
  paid_invoice_count: number;
  total_net_revenue_minor: number;
  total_commission_minor: number;
  trial_started_at: number | null;
  first_paid_at: number | null;
  churned_at?: number | null;
  attribution_blocked?: number;
  gdpr_redacted_at?: number | null;
  created_at: number;
  updated_at: number;
}

export interface ConversionRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: "live" | "test";
  external_event_id: string;
  external_order_id: string;
  alternate_order_id?: string | null;
  customer_id: string;
  affiliate_id: string;
  coupon_id: string | null;
  channel: "web" | "ios" | "android" | "api";
  event_kind: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
  sku_code: string | null;
  original_currency: string;
  original_gross_minor: number;
  base_currency: string;
  fx_rate_micros: number;
  gross_amount_minor: number;
  tax_amount_minor: number;
  store_fee_amount_minor: number;
  net_basis_amount_minor: number;
  refunded_amount_minor: number;
  status: "pending" | "flagged_hold" | "approved" | "partially_refunded" | "voided" | "clawed_back" | "rejected";
  risk_score: number;
  risk_reasons_json: string;
  matures_at: number;
  approved_at: number | null;
  created_at: number;
}

export interface CommissionRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: "live" | "test";
  conversion_id: string | null;
  bonus_id: string | null;
  affiliate_id: string;
  commission_tier: 1 | 2;
  currency: string;
  amount_minor: number;
  original_amount_minor: number;
  status: "pending" | "flagged_hold" | "approved" | "locked_in_batch" | "paid" | "voided" | "clawed_back";
  payout_item_id: string | null;
  ledger_tx_id: string;
  matures_at: number;
  created_at: number;
  updated_at: number;
  /** Why it was taken back or reduced; kept when it's given back, so read it only for a reduced or reversed one. */
  reversal_code?: CommissionReversalCode | null;
  /** What a person wrote for the partner about it. */
  reversal_note?: string | null;
}

export type CommissionReversalCode = "refund" | "chargeback" | "rejected" | "partner_removed" | "bonus_lost" | "reassigned";

export interface AffiliateBalanceRow {
  org_id: string;
  program_id: string;
  env_mode?: "live" | "test";
  affiliate_id: string;
  currency: string;
  pending_minor: number;
  payable_minor: number;
  locked_minor: number;
  lifetime_paid_minor: number;
  last_ledger_seq: number;
  updated_at: number;
}

export interface AffiliateTaxProfileRow {
  affiliate_id: string;
  org_id: string;
  program_id: string;
  legal_name: string;
  entity_type: "individual" | "corporation" | "llc" | "partnership";
  country_code: string;
  tax_form_type: "W9" | "W8BEN" | "W8BENE" | "DAC7";
  tin_last4: string;
  tin_encrypted?: string | null;
  tin_issuing_country?: string | null;
  vat_id?: string | null;
  birth_date?: string | null;
  business_reg_number?: string | null;
  permanent_establishment_countries_json?: string | null;
  backup_withholding_bps?: number;
  llc_tax_classification?: "D" | "C" | "S" | "P" | null;
  address_line: string;
  electronic_signature: string;
  status: "unsubmitted" | "pending_review" | "verified" | "rejected";
  review_note: string | null;
  expires_at: number | null;
  signed_at: number;
  verified_at: number | null;
}

export interface DealRegistrationRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: "live" | "test";
  affiliate_id: string;
  prospect_email: string;
  normalized_email_hash: string;
  normalized_prospect_email?: string;
  prospect_domain: string | null;
  company_name: string;
  contact_name: string | null;
  estimated_value_minor: number;
  currency: string;
  notes: string;
  status: "submitted" | "pending" | "approved" | "rejected" | "converted" | "expired";
  reviewer_note: string | null;
  converted_customer_id: string | null;
  expires_at: number;
  gdpr_redacted_at?: number | null;
  created_at: number;
  updated_at: number;
  reviewed_at: number | null;
}

export interface LocalApiKeyRow {
  key_id: string;
  org_id: string;
  program_id: string | null;
  label: string;
  key_prefix: string;
  secret_sha256_hex: string | null;
  key_type: "publishable" | "secret";
  env_mode: "live" | "test";
  scopes_json: string;
  created_by_role: "owner" | "admin" | "partner_manager" | "finance" | "developer" | "viewer";
  created_by_user_id: string | null;
  revoked_at: number | null;
  last_used_at: number | null;
  created_at: number;
}

export interface AdminUserRow {
  id: string;
  org_id: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: "owner" | "admin" | "partner_manager" | "finance" | "developer" | "viewer";
  password_updated_at: number | null;
  session_version: number;
  created_at: number;
  last_login_at: number | null;
}

export interface PendingWebhookRefundRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: "live" | "test";
  external_order_id: string;
  alternate_order_id: string | null;
  external_event_id: string;
  refund_amount_minor: number;
  currency: string;
  reason: string | null;
  full_refund: number;
  is_net_of_tax: number;
  is_dispute: number;
  created_at: number;
  expires_at: number;
}

export interface PayoutWebhookEventRow {
  event_id: string;
  org_id: string;
  program_id: string | null;
  provider: string;
  payout_item_id: string | null;
  event_type: string;
  status_applied: string;
  payload_json: string;
  processed_at: number;
}

export interface PartnerContractRow {
  id: string;
  org_id: string;
  program_id: string;
  scope_type: "program" | "group" | "affiliate";
  scope_target_id: string | null;
  title: string;
  version: number;
  summary_note: string | null;
  body_markdown: string;
  content_sha256_hex: string;
  require_acceptance_before_payout: number;
  active: number;
  created_by_actor: string | null;
  created_at: number;
  updated_at: number;
}

export interface PartnerContractAcceptanceRow {
  id: string;
  org_id: string;
  program_id: string;
  contract_id: string;
  contract_version: number;
  affiliate_id: string;
  signer_full_name: string;
  signer_email: string;
  signer_ip_hash: string;
  user_agent: string | null;
  content_sha256_hex: string;
  accepted_at: number;
}

/** Ledger entries still to be posted for a commission change (see ledger-intents.ts). */
export interface LedgerPostIntentRow {
  idempotency_key: string;
  org_id: string;
  program_id: string;
  env_mode: string;
  posts_json: string;
  created_at: number;
  taken_at: number;
}
