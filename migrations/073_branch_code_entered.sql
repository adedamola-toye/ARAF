-- Branch Codes are entered by the originator on each request (business decision, 28 Nov 2026), like DAO Codes.
-- The branch list, staff branches and their import log added in 064 are removed, with the submission switch.
DROP TABLE IF EXISTS staff_branches;
DROP TABLE IF EXISTS booking_directory_imports;
DROP TABLE IF EXISTS branches;
DELETE FROM feature_switches WHERE key = 'BOOKING_ATTRIBUTION_REQUIRED';
