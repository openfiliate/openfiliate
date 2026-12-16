-- The consent mode the program's tracking script last reported (of.js data-consent; "none" = stores
-- without asking), for the EU/UK consent check in tracking health. `applyDataPlaneSchema` does the same.
ALTER TABLE programs ADD COLUMN observed_consent_mode TEXT;
ALTER TABLE programs ADD COLUMN observed_consent_at INTEGER;
-- "auto": visitors from the EEA, UK and Switzerland get nothing stored until consent (new programs);
-- "site" or NULL (programs created before): the site's script tag decides (data-consent).
ALTER TABLE programs ADD COLUMN consent_policy TEXT;
