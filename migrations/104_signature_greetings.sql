-- ARAF Signature Greetings: a central, versioned library of approved welcome messages, approved special
-- occasions and a record of which message each person saw (for rotation, same-session stability and usage).
-- Selection is deterministic and needs no AI call.

-- Companion personalities, as set out for Signature Greetings.
ALTER TABLE araf_team_members DROP CONSTRAINT IF EXISTS araf_team_members_voice_check;
UPDATE araf_team_members SET voice = CASE voice
  WHEN 'SHORTCUTS' THEN 'CLARITY' WHEN 'ONE_STEP' THEN 'PRECISION' WHEN 'NOTHING_MISSED' THEN 'WARMTH' WHEN 'CUSTOMER_SIDE' THEN 'ENERGY' ELSE voice END;
UPDATE araf_team_members SET voice = 'CLARITY'   WHERE code = 'tomiwa';
UPDATE araf_team_members SET voice = 'PRECISION' WHERE code = 'paul';
UPDATE araf_team_members SET voice = 'WARMTH'    WHERE code = 'damilola';
UPDATE araf_team_members SET voice = 'ENERGY'    WHERE code = 'chioma';
ALTER TABLE araf_team_members ALTER COLUMN voice SET DEFAULT 'CLARITY';
ALTER TABLE araf_team_members ADD CONSTRAINT araf_team_members_voice_check CHECK (voice IN ('CLARITY','PRECISION','WARMTH','ENERGY'));

CREATE TABLE welcome_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,30}$'),
  category        text NOT NULL CHECK (category IN ('FIRST_LOGIN','OCCASION','RETURNED','URGENT','UNFINISHED','COMPLETED','ROLE','WEEKLY','MONTHLY','TIME','GENERAL')),
  content         text NOT NULL CHECK (length(content) BETWEEN 5 AND 400),
  roles           text[] NOT NULL DEFAULT '{}',   -- empty: every role
  situations      text[] NOT NULL DEFAULT '{}',   -- e.g. MORNING, MONDAY, MONTH_END, an occasion code; empty: any
  voices          text[] NOT NULL DEFAULT '{}',   -- companion personalities; empty: all four
  required_fields text[] NOT NULL DEFAULT '{}',   -- placeholders the message needs, e.g. {returnedCount}
  priority        int NOT NULL DEFAULT 100 CHECK (priority BETWEEN 1 AND 999),  -- lower is preferred within a category
  active          boolean NOT NULL DEFAULT false,
  version         int NOT NULL DEFAULT 1,
  created_by      uuid REFERENCES staff(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid REFERENCES staff(id),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX welcome_messages_pick_idx ON welcome_messages(category, active, priority);

-- Every version of every message, never changed.
CREATE TABLE welcome_message_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  uuid NOT NULL REFERENCES welcome_messages(id),
  version     int NOT NULL,
  snapshot    jsonb NOT NULL,
  changed_by  uuid REFERENCES staff(id),
  reason      text,
  changed_at  timestamptz NOT NULL,
  UNIQUE (message_id, version)
);
CREATE FUNCTION welcome_message_versions_append_only() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'welcome message versions cannot be changed or deleted'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER welcome_message_versions_append_only BEFORE UPDATE OR DELETE ON welcome_message_versions
  FOR EACH ROW EXECUTE FUNCTION welcome_message_versions_append_only();

-- Special occasions are entered by a Super Admin from approved calendars and verified local announcements.
-- ARAF never works out Islamic dates itself and never assumes anyone's personal beliefs.
CREATE TABLE special_occasions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_]{1,30}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  kind        text NOT NULL CHECK (kind IN ('ISLAMIC','NATIONAL','BANK')),
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,
  enabled     boolean NOT NULL DEFAULT false,
  source      text NOT NULL CHECK (length(source) BETWEEN 3 AND 300),   -- the approved calendar or announcement
  updated_by  uuid REFERENCES staff(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);

-- Which greeting each person saw, per session. Used to keep one greeting per session, to avoid repeating
-- the last ten, and for usage counts. message_id is null when ARAF used its built-in generic greeting.
CREATE TABLE welcome_message_views (
  id          bigserial PRIMARY KEY,
  staff_id    uuid NOT NULL REFERENCES staff(id),
  session_id  uuid,
  message_id  uuid REFERENCES welcome_messages(id),
  version     int,
  category    text NOT NULL,
  fallback    text,
  shown_at    timestamptz NOT NULL
);
CREATE INDEX welcome_message_views_staff_idx ON welcome_message_views(staff_id, shown_at DESC);
CREATE UNIQUE INDEX welcome_message_views_session_idx ON welcome_message_views(staff_id, session_id) WHERE session_id IS NOT NULL;
CREATE INDEX welcome_message_views_message_idx ON welcome_message_views(message_id);

ALTER TABLE welcome_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE welcome_message_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE special_occasions ENABLE ROW LEVEL SECURITY;
ALTER TABLE welcome_message_views ENABLE ROW LEVEL SECURITY;
