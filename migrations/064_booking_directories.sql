-- ARAF 2.0 Phase 0: booking attribution directories.
--
-- DAO Code and Branch Code are Core Banking booking attribution fields. They are held as text so leading zeros
-- are never lost. A staff member's DAO Code and the branches they may book for come from the Bank's directory
-- files (CSV import by a Super Admin). Each financing request keeps a snapshot of its originator's attribution,
-- taken from the profile, so later directory changes or reassignment never rewrite who originated it.

CREATE TABLE branches (
  code        text PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{1,12}$'),
  name        text NOT NULL CHECK (length(trim(name)) >= 2),
  region      text,
  state       text,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES staff(id)
);

ALTER TABLE staff ADD COLUMN dao_code text CHECK (dao_code IS NULL OR dao_code ~ '^[A-Z0-9][A-Z0-9/-]{1,29}$');
CREATE UNIQUE INDEX staff_dao_code_uq ON staff (dao_code) WHERE dao_code IS NOT NULL;

-- The branches a staff member may originate for. At most one default.
CREATE TABLE staff_branches (
  staff_id    uuid NOT NULL REFERENCES staff(id),
  branch_code text NOT NULL REFERENCES branches(code),
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, branch_code)
);
CREATE UNIQUE INDEX staff_branches_one_default ON staff_branches (staff_id) WHERE is_default;

-- Every directory import (counts, file name and fingerprint). The rows themselves are in the audit trail.
CREATE TABLE booking_directory_imports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('BRANCHES','STAFF_ATTRIBUTION')),
  filename     text NOT NULL,
  sha256       text NOT NULL,
  counts       jsonb NOT NULL,
  imported_by  uuid NOT NULL REFERENCES staff(id),
  imported_at  timestamptz NOT NULL
);

-- Originator attribution snapshot: {name, email, daoCode, daoSource, branchCode, branchName, region, businessUnit, capturedAt}.
-- Set when the draft is created, refreshed while it is a draft, frozen at submission.
ALTER TABLE applications ADD COLUMN originator jsonb;

INSERT INTO feature_switches (key, label, enabled, note) VALUES
  ('BOOKING_ATTRIBUTION_REQUIRED', 'Require DAO Code and Branch Code from the staff directory', false,
   'When on, a financing request can be submitted only when its originator has a DAO Code and a Branch Code in the staff directory. Turn on once the directory files are loaded.')
ON CONFLICT DO NOTHING;
