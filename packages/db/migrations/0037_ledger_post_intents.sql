-- Ledger entries a request is about to post, written together with the commission change they belong to and
-- removed once posted. The hourly job posts whatever an interrupted request left behind.
CREATE TABLE IF NOT EXISTS ledger_post_intents (
  idempotency_key TEXT NOT NULL,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  posts_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  taken_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, program_id, env_mode, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_ledger_post_intents_queue ON ledger_post_intents(taken_at, created_at);
