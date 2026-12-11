-- Opt-outs made from the signed unsubscribe link in a partner email (proof the person reads that
-- mailbox), per workspace, lowercased address and email category. Sending always honours them,
-- whatever partner memberships exist under the address. `applyDataPlaneSchema` creates the same table.
CREATE TABLE IF NOT EXISTS email_optouts (
  org_id TEXT NOT NULL,
  email TEXT NOT NULL,
  category TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, email, category)
);
