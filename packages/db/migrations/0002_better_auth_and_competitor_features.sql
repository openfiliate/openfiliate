-- OpenFiliate Data Plane Migration 0002
-- Adds Better Auth tables (core + organization plugin), Durable Workflow Run Inspector table,
-- Program Guardrails (Brand-Bidding keywords, Double-Sided incentives, Custom Signup Fields, Custom CSS),
-- and Direct Partner Invitations.

CREATE TABLE IF NOT EXISTS ba_user (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ba_session (
  id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  user_id TEXT NOT NULL REFERENCES ba_user(id) ON DELETE CASCADE,
  active_organization_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_ba_session_user ON ba_session(user_id);

CREATE TABLE IF NOT EXISTS ba_account (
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
);
CREATE INDEX IF NOT EXISTS idx_ba_account_user ON ba_account(user_id);

CREATE TABLE IF NOT EXISTS ba_verification (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS ba_organization (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  logo TEXT,
  created_at INTEGER NOT NULL,
  metadata TEXT
);

CREATE TABLE IF NOT EXISTS ba_member (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES ba_organization(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES ba_user(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ba_member_org_user ON ba_member(organization_id, user_id);

CREATE TABLE IF NOT EXISTS ba_invitation (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES ba_organization(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at INTEGER NOT NULL,
  inviter_id TEXT NOT NULL REFERENCES ba_user(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

-- Durable Cloudflare Workflow Run Tracking (Step-by-step audit trail)
CREATE TABLE IF NOT EXISTS workflow_runs (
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
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_org ON workflow_runs(org_id, started_at DESC);

-- Competitor Parity: Brand-Bidding Guardrails, Double-Sided Buyer Offers, Custom Signup Fields & White-Label CSS
CREATE TABLE IF NOT EXISTS program_guardrails (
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
  updated_at INTEGER NOT NULL
);

-- Direct Partner Invitations (Pre-approved links with optional VIP group & custom rate)
CREATE TABLE IF NOT EXISTS affiliate_invitations (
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
);
CREATE INDEX IF NOT EXISTS idx_affiliate_invitations_org ON affiliate_invitations(org_id, program_id, created_at DESC);
