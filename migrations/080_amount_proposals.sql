-- Amount proposals (Dec 2026): a credit approver (Second Credit Reviewer, Unit Head, Divisional Head) may propose a
-- LOWER amount with a reason. ARAF records a revised assessment at that amount; the request goes to the RM, who
-- accepts (the revised assessment becomes the approved terms) or declines; it then returns to the proposer.
ALTER TABLE retail_assessments DROP CONSTRAINT IF EXISTS retail_assessments_kind_check;
ALTER TABLE retail_assessments ADD CONSTRAINT retail_assessments_kind_check CHECK (kind IN ('PRELIMINARY','FINAL','REVISION'));

CREATE TABLE IF NOT EXISTS amount_proposals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES applications(id),
  stage           text NOT NULL CHECK (stage IN ('SECOND_CREDIT_REVIEW','UNIT_HEAD_REVIEW','DIVISIONAL_HEAD_REVIEW')),
  proposed_by     uuid NOT NULL REFERENCES staff(id),
  proposed_role   text NOT NULL,
  from_kobo       bigint NOT NULL CHECK (from_kobo > 0),
  to_kobo         bigint NOT NULL CHECK (to_kobo > 0 AND to_kobo < from_kobo),
  reason          text NOT NULL,
  assessment_id   uuid NOT NULL REFERENCES retail_assessments(id),
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','DECLINED','CANCELLED')),
  decided_by      uuid REFERENCES staff(id),
  decision_note   text,
  created_at      timestamptz NOT NULL,
  decided_at      timestamptz
);
CREATE INDEX IF NOT EXISTS amount_proposals_app_idx ON amount_proposals(application_id, created_at DESC);
-- At most one proposal waiting for the RM per request.
CREATE UNIQUE INDEX IF NOT EXISTS amount_proposals_one_pending ON amount_proposals(application_id) WHERE status = 'PENDING';
