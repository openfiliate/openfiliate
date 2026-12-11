-- Account pre-takeover protection (someone registers an address before its owner and uses the account
-- until the owner proves the mailbox). `applyDataPlaneSchema` makes the same changes.
-- - affiliates.sessions_valid_after: partner-portal sessions issued before it are revoked (set for the
--   proven address's partner records when the proof may follow someone else's use of the account).
-- - local_api_keys.suspended_at / webhook_endpoints.suspended_at: paused for the workspace owner's
--   access review. A suspended key keeps revoked_at set (every key lookup refuses it) and a suspended
--   webhook keeps status 'disabled' (no deliveries) until the owner keeps (resumes, new signing secret)
--   or removes it.
ALTER TABLE affiliates ADD COLUMN sessions_valid_after INTEGER;
ALTER TABLE local_api_keys ADD COLUMN suspended_at INTEGER;
ALTER TABLE webhook_endpoints ADD COLUMN suspended_at INTEGER;
