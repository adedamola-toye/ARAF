-- Insurance desk cutover: only requests that reach the insurance stage (offer preparation) from
-- 15 Dec 2026 00:00 Lagos (2026-12-14 23:00 UTC) onward are processed on the desk. Earlier requests stay on
-- the previous insurance-evidence flow because many customers had already paid insurance before the desk started.
ALTER TABLE insurance_settings
  ADD COLUMN IF NOT EXISTS desk_start_at timestamptz NOT NULL DEFAULT '2026-12-14T23:00:00Z';
UPDATE insurance_settings
   SET desk_start_at = '2026-12-14T23:00:00Z'
 WHERE id = 1 AND desk_start_at IS NULL;
