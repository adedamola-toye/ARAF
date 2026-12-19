-- The ARAF Team: companions shown to staff, balanced assignment, guidance preferences and guide progress.
-- Companions guide only. Nothing here can approve, decline, submit or change a facility.

-- The four companions. Names and designations are data a Super Admin can change; code refers to the stable key only.
CREATE TABLE araf_team_members (
  code          text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  display_name  text NOT NULL CHECK (length(display_name) BETWEEN 2 AND 80),
  designation   text NOT NULL CHECK (length(designation) BETWEEN 2 AND 80),
  avatar_path   text NOT NULL CHECK (avatar_path ~ '^/assets/araf-team/[a-z0-9_/-]+\.png$'),
  portrait_path text NOT NULL CHECK (portrait_path ~ '^/assets/araf-team/[a-z0-9_/-]+\.png$'),
  active        boolean NOT NULL DEFAULT true,   -- shown at all
  accepts_new   boolean NOT NULL DEFAULT true,   -- receives new staff in balanced assignment
  sort          int NOT NULL DEFAULT 0,
  updated_by    uuid REFERENCES staff(id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO araf_team_members (code, display_name, designation, avatar_path, portrait_path, sort) VALUES
  ('tomiwa',   'Tomiwa Adebanjo',       'Product & Digital Lead',      '/assets/araf-team/tomiwa/avatar.png',   '/assets/araf-team/tomiwa/portrait.png',   1),
  ('paul',     'Paul Toje',             'Product Lead',                '/assets/araf-team/paul/avatar.png',     '/assets/araf-team/paul/portrait.png',     2),
  ('damilola', 'Oluwadamilola Ajayi',   'Product Manager',             '/assets/araf-team/damilola/avatar.png', '/assets/araf-team/damilola/portrait.png', 3),
  ('chioma',   'Chioma Onah-Ojobo',     'Customer Experience Lead',    '/assets/araf-team/chioma/avatar.png',   '/assets/araf-team/chioma/portrait.png',   4)
ON CONFLICT DO NOTHING;

-- One companion per staff member. Assigned to whichever companion has the fewest active staff (ties at random);
-- nothing about the staff member is used. Reassignment is Super Admin only and audited.
CREATE TABLE companion_assignments (
  staff_id     uuid PRIMARY KEY REFERENCES staff(id),
  member_code  text NOT NULL REFERENCES araf_team_members(code),
  method       text NOT NULL CHECK (method IN ('BALANCED','REPLACED','SUPER_ADMIN')),
  assigned_by  uuid REFERENCES staff(id),
  reason       text,
  assigned_at  timestamptz NOT NULL
);
CREATE INDEX companion_assignments_member_idx ON companion_assignments(member_code);

-- Every assignment and reassignment, never changed.
CREATE TABLE companion_assignment_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id     uuid NOT NULL REFERENCES staff(id),
  from_code    text REFERENCES araf_team_members(code),
  to_code      text NOT NULL REFERENCES araf_team_members(code),
  method       text NOT NULL CHECK (method IN ('BALANCED','REPLACED','SUPER_ADMIN')),
  actor_id     uuid REFERENCES staff(id),
  reason       text,
  occurred_at  timestamptz NOT NULL
);
CREATE INDEX companion_assignment_history_staff_idx ON companion_assignment_history(staff_id, occurred_at);
CREATE FUNCTION companion_history_append_only() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'companion assignment history cannot be changed or deleted'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER companion_history_append_only BEFORE UPDATE OR DELETE ON companion_assignment_history
  FOR EACH ROW EXECUTE FUNCTION companion_history_append_only();

-- Each person's own experience settings.
CREATE TABLE experience_preferences (
  staff_id          uuid PRIMARY KEY REFERENCES staff(id),
  guidance_mode     text NOT NULL DEFAULT 'SHOW' CHECK (guidance_mode IN ('ASK','SHOW','GUIDE')),
  welcomed_at       timestamptz,     -- first-login welcome seen or skipped
  last_briefing_at  timestamptz,     -- returning briefing last shown
  companion_minimised boolean NOT NULL DEFAULT false,
  updated_at        timestamptz NOT NULL
);

-- Spotlight guide progress per person, guide and guide version.
CREATE TABLE guide_progress (
  staff_id      uuid NOT NULL REFERENCES staff(id),
  guide_id      text NOT NULL CHECK (guide_id ~ '^[a-z0-9][a-z0-9.-]{2,60}$'),
  guide_version int NOT NULL CHECK (guide_version > 0),
  status        text NOT NULL CHECK (status IN ('STARTED','COMPLETED','LEFT')),
  last_step     int NOT NULL DEFAULT 0 CHECK (last_step BETWEEN 0 AND 99),
  started_at    timestamptz NOT NULL,
  finished_at   timestamptz,
  updated_at    timestamptz NOT NULL,
  PRIMARY KEY (staff_id, guide_id, guide_version)
);

-- Everything starts off; a Super Admin turns each part on.
INSERT INTO feature_switches (key, label, enabled, note) VALUES
  ('ARAF_TEAM',      'ARAF Team companions and welcome', false, 'Shows each person their ARAF Team companion, the first-login welcome and the returning briefing.'),
  ('ARAF_SPOTLIGHT', 'ARAF Spotlight guidance',          false, 'Step-by-step on-screen guidance. It points at things; the employee always does the final action.')
ON CONFLICT DO NOTHING;

ALTER TABLE araf_team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_assignment_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE experience_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE guide_progress ENABLE ROW LEVEL SECURITY;
