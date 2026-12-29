-- Devices a brand user has signed in from (keyed hashes only), so a sign-in from a new device can be reported
-- to the account's owner by email. `applyDataPlaneSchema` makes the same change.
CREATE TABLE IF NOT EXISTS brand_known_devices (
  email TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  network_hash TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (email, device_hash)
);
