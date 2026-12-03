-- Disbursement cutoff (Dec 2026): the time, in Lagos, after which a facility that becomes ready for disbursement is
-- processed on the next business day. Confirmed as 4:00 pm; configurable by the Super Admin (audited).
CREATE TABLE IF NOT EXISTS disbursement_settings (
  id          int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cutoff_time time NOT NULL DEFAULT '16:00',
  updated_by  uuid REFERENCES staff(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO disbursement_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
