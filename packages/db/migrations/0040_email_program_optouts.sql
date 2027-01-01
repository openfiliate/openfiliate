-- Email opt-outs kept per program (brand). The workspace-wide table `email_optouts` stays and still covers
-- every program; a program's own row (opted_out 1 = stopped, 0 = switched back on) wins over it.
-- `applyDataPlaneSchema` makes the same change.
CREATE TABLE IF NOT EXISTS email_program_optouts (
  org_id TEXT NOT NULL,
  email TEXT NOT NULL,
  category TEXT NOT NULL,
  program_id TEXT NOT NULL,
  opted_out INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, email, category, program_id)
);
