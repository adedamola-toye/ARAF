-- Executive Management Report and regional reports (Dec 2026).
--
-- Executive Management Report: bank-wide, sent to the email list the Super Admin keeps under Reports.
-- Regional report: the same format for one sales line (DBC North, DBC South, DBC Merchant Officers, WakeelBoost),
-- sent to the Unit Heads the Super Admin assigns to that line plus any extra emails added for it.
-- Targets: annual disbursement (risk asset) targets per sales line, set by the Super Admin; a month's target is
-- one twelfth of the year's. 2027 is seeded as the product owner set it on 19 Dec 2026: ₦200bn in total —
-- WakeelBoost ₦60bn and ₦140bn for the other sales teams, split equally between the three DBC lines.
-- Daily at 07:30 on business days (the previous day; Monday covers Friday to Sunday) and weekly on Friday at
-- 16:00 (Monday 00:00 to Friday 16:00). Recipients must be @altbank.ng addresses. Every change is audited and
-- nothing is deleted: a removed recipient keeps its row with who removed it, when and why.

CREATE TABLE report_recipients (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report          text NOT NULL CHECK (report IN ('EXECUTIVE','REGIONAL')),
  line            text CHECK (line IN ('DBC_NORTH','DBC_SOUTH','DBC_MO','WAKEELBOOST')),
  email           text NOT NULL CHECK (email = lower(btrim(email)) AND email ~ '^[a-z0-9._%+''-]+@altbank\.ng$'),
  reason          text NOT NULL CHECK (length(btrim(reason)) >= 3),
  added_by        uuid NOT NULL REFERENCES staff(id),
  added_at        timestamptz NOT NULL,
  removed_by      uuid REFERENCES staff(id),
  removed_at      timestamptz,
  removed_reason  text,
  CHECK ((report = 'REGIONAL') = (line IS NOT NULL)),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL)),
  CHECK (removed_at IS NULL OR length(btrim(coalesce(removed_reason, ''))) >= 3)
);
CREATE UNIQUE INDEX report_recipients_live_uq ON report_recipients (report, coalesce(line, ''), email) WHERE removed_at IS NULL;

-- The sales line whose report each Unit Head receives (set by the Super Admin; one line per Unit Head).
CREATE TABLE unit_head_report_lines (
  staff_id   uuid PRIMARY KEY REFERENCES staff(id),
  line       text NOT NULL CHECK (line IN ('DBC_NORTH','DBC_SOUTH','DBC_MO','WAKEELBOOST')),
  reason     text NOT NULL CHECK (length(btrim(reason)) >= 3),
  set_by     uuid NOT NULL REFERENCES staff(id),
  set_at     timestamptz NOT NULL
);

-- Generated report PDFs, attached to outbox emails by id (not customer documents: no customer data inside).
CREATE TABLE report_files (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  filename    text NOT NULL,
  mime_type   text NOT NULL,
  content     bytea NOT NULL,
  created_at  timestamptz NOT NULL
);
ALTER TABLE notification_outbox ADD COLUMN report_file_ids uuid[] NOT NULL DEFAULT '{}';

-- One row per report, period and recipient: a period is never sent twice to the same address.
CREATE TABLE report_deliveries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL,
  period_key  text NOT NULL,
  audience    text NOT NULL,           -- 'EXECUTIVE' or the sales line of a regional report
  email       text NOT NULL,
  outbox_id   uuid REFERENCES notification_outbox(id),
  created_at  timestamptz NOT NULL,
  UNIQUE (code, period_key, audience, email)
);

ALTER TABLE schedule_settings DROP CONSTRAINT schedule_settings_code_check;
ALTER TABLE schedule_settings ADD CONSTRAINT schedule_settings_code_check
  CHECK (code IN ('WEEKLY_DIGEST','MONTHLY_REPORT','DH_WEEKLY_REPORT','TEAM_WEEKLY_REPORT','PERSONAL_BRIEFING','EXEC_DAILY_REPORT','EXEC_WEEKLY_REPORT'));
INSERT INTO schedule_settings (code, enabled, day_of_month, hour, minute) VALUES
  ('EXEC_DAILY_REPORT', true, NULL, 7, 30),
  ('EXEC_WEEKLY_REPORT', true, NULL, 16, 0)
ON CONFLICT (code) DO NOTHING;

-- Annual targets per sales line. Never edited in place: a new value supersedes the previous one (history kept).
CREATE TABLE sales_line_targets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  line           text NOT NULL CHECK (line IN ('DBC_NORTH','DBC_SOUTH','DBC_MO','WAKEELBOOST')),
  year           int NOT NULL CHECK (year BETWEEN 2024 AND 2100),
  annual_kobo    bigint NOT NULL CHECK (annual_kobo > 0),
  reason         text NOT NULL CHECK (length(btrim(reason)) >= 3),
  set_by         uuid REFERENCES staff(id),     -- NULL only for the seeded 2027 targets
  set_at         timestamptz NOT NULL,
  superseded_at  timestamptz
);
CREATE UNIQUE INDEX sales_line_targets_live_uq ON sales_line_targets (line, year) WHERE superseded_at IS NULL;
INSERT INTO sales_line_targets (line, year, annual_kobo, reason, set_at) VALUES
  ('WAKEELBOOST', 2027, 6000000000000, '2027 target set by the product owner (19 Dec 2026): WakeelBoost ₦60bn of ₦200bn.', now()),
  ('DBC_NORTH',   2027, 4666666666667, '2027 target set by the product owner (19 Dec 2026): ₦140bn for the sales teams, split equally.', now()),
  ('DBC_SOUTH',   2027, 4666666666667, '2027 target set by the product owner (19 Dec 2026): ₦140bn for the sales teams, split equally.', now()),
  ('DBC_MO',      2027, 4666666666666, '2027 target set by the product owner (19 Dec 2026): ₦140bn for the sales teams, split equally.', now());

ALTER TABLE sales_line_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_head_report_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_deliveries ENABLE ROW LEVEL SECURITY;
