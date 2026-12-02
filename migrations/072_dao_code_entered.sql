-- DAO Codes are entered by the originator on each request (business decision, 28 Nov 2026), not loaded from a
-- staff file. The staff DAO column added in 064 is removed; branch lists stay.
DROP INDEX IF EXISTS staff_dao_code_uq;
ALTER TABLE staff DROP COLUMN IF EXISTS dao_code;
UPDATE feature_switches
   SET label = 'Require a Branch Code from the staff branch list',
       note = 'When on, a financing request can be submitted only when its originator has at least one branch in the staff branch list. The DAO Code is always entered by the originator.'
 WHERE key = 'BOOKING_ATTRIBUTION_REQUIRED';
