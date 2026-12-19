-- Each ARAF Team companion speaks in one voice. The voice decides how a line is said, never what it says:
-- every line is built from ARAF's own rules and the person's own data. A Super Admin can change it.
ALTER TABLE araf_team_members ADD COLUMN voice text NOT NULL DEFAULT 'ONE_STEP'
  CHECK (voice IN ('SHORTCUTS','ONE_STEP','NOTHING_MISSED','CUSTOMER_SIDE'));
UPDATE araf_team_members SET voice = 'SHORTCUTS'      WHERE code = 'tomiwa';
UPDATE araf_team_members SET voice = 'ONE_STEP'       WHERE code = 'paul';
UPDATE araf_team_members SET voice = 'NOTHING_MISSED' WHERE code = 'damilola';
UPDATE araf_team_members SET voice = 'CUSTOMER_SIDE'  WHERE code = 'chioma';
