-- AI-assistant tokens a partner created on a self-hosted portal (POST /portal/api/mcp-token): only a
-- hash of each token's id is kept, so the partner can list and revoke them ("disconnect all AI
-- assistants"). A token whose id isn't here (or is revoked) is refused. `applyDataPlaneSchema` creates
-- the same table.
CREATE TABLE IF NOT EXISTS partner_mcp_tokens (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  token_id_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_partner_mcp_tokens_aff ON partner_mcp_tokens(org_id, affiliate_id, created_at DESC);
