-- Submitting a retail request now has ARAF analyse the bank statements first. While that runs the request is
-- held (still with the RM, not editable). When the analysis finishes ARAF writes a short credit memo; the
-- request then goes on to the Team Lead, or back to the RM when the DSR is above the limit or the statements
-- could not be read.
ALTER TABLE applications ADD COLUMN analysis_hold jsonb;
CREATE INDEX applications_analysis_hold_idx ON applications ((analysis_hold->>'state')) WHERE analysis_hold IS NOT NULL;

-- ARAF calculates affordability from the statements: switched on (Dec 2026).
UPDATE feature_switches SET enabled = true, updated_at = now() WHERE key = 'ARAF_STATEMENT_DSR';
