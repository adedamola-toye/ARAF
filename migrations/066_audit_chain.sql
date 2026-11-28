-- ARAF 2.0 Phase 0: tamper-evident audit trail.
--
-- audit_events was already append-only (no UPDATE, DELETE or TRUNCATE). It is now also hash-chained: a sealing
-- job gives each row, in order, seal_seq, prev_hash (the previous row's hash) and row_hash = SHA-256 of
-- prev_hash and the row's canonical content. Changing, removing or reordering any sealed row breaks every hash
-- after it, which the daily verifier detects and reports.
--
-- Canonical content: jsonb_strip_nulls(to_jsonb(row)) without the seal columns, as text. Null columns are
-- dropped so that a nullable column added later does not change the content of older rows. A future column must
-- therefore be nullable (or the verifier must exclude it).
--
-- The only update ever allowed is sealing: setting the seal columns once, on an unsealed row, with every other
-- column unchanged.

ALTER TABLE audit_events ADD COLUMN seal_seq bigint UNIQUE;
ALTER TABLE audit_events ADD COLUMN prev_hash text;
ALTER TABLE audit_events ADD COLUMN row_hash text;
ALTER TABLE audit_events ADD COLUMN sealed_at timestamptz;
CREATE INDEX audit_events_unsealed ON audit_events (id) WHERE seal_seq IS NULL;

CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.seal_seq IS NULL AND NEW.seal_seq IS NOT NULL AND NEW.row_hash IS NOT NULL AND NEW.prev_hash IS NOT NULL
     AND (to_jsonb(NEW) - 'seal_seq' - 'prev_hash' - 'row_hash' - 'sealed_at') = (to_jsonb(OLD) - 'seal_seq' - 'prev_hash' - 'row_hash' - 'sealed_at')
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TABLE audit_chain_checks (
  id            bigserial PRIMARY KEY,
  checked_at    timestamptz NOT NULL,
  rows_checked  bigint NOT NULL,
  last_seq      bigint,
  ok            boolean NOT NULL,
  broken_seq    bigint,
  broken_id     bigint,
  detail        text,
  checked_by    uuid REFERENCES staff(id)
);

ALTER TABLE autopilot_alerts DROP CONSTRAINT autopilot_alerts_kind_check;
ALTER TABLE autopilot_alerts ADD CONSTRAINT autopilot_alerts_kind_check CHECK (kind IN ('JOB_DEAD','STALLED','UNASSIGNED','AUDIT_CHAIN'));
