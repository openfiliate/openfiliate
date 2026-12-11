-- Passwordless "email me a sign-in link" for the partner portal.
-- Only the SHA-256 digest of the emailed token is stored; each row is bound to one purpose,
-- org, email and membership, expires after 15 minutes and is spent once (atomic compare-and-set).
CREATE TABLE IF NOT EXISTS auth_magic_links (
  token_hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  org_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  email TEXT NOT NULL,
  return_to TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_auth_magic_links_email ON auth_magic_links(purpose, org_id, email, consumed_at);
CREATE INDEX IF NOT EXISTS idx_auth_magic_links_exp ON auth_magic_links(expires_at);
