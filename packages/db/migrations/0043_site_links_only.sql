-- 1: the program's partners share only links to its own site (`?via=<handle>`). No short links are made or
-- shown, and the ones made before answer 404. `applyDataPlaneSchema` makes the same change.
ALTER TABLE programs ADD COLUMN site_links_only INTEGER NOT NULL DEFAULT 0;
