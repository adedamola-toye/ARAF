-- Closure feedback: a Super Admin closes a CRM ticket or financing request and the note is shown on
-- that ticket/request. Existing closed rows keep NULL; no backfill is needed.
ALTER TABLE crm_tickets ADD COLUMN IF NOT EXISTS closure_feedback text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS closure_feedback text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS closed_by uuid REFERENCES staff(id);
