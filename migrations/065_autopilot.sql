-- ARAF 2.0 Phase 0: ARAF Autopilot, the background orchestration engine.
--
-- facility_events  every facility state change, written in the same transaction as the change (transactional
--                  outbox), so no automation is ever triggered by a change that was rolled back.
-- autopilot_jobs   durable automated tasks. A job's idempotency key is unique, so a retry or a second worker can
--                  never create a second job, and handlers record their outcome under that key. Jobs are claimed
--                  with SKIP LOCKED under a lease; a crashed worker's job is picked up again when the lease ends.
-- autopilot_job_attempts  one row per attempt: every automated task has a recorded outcome.
-- autopilot_alerts facilities that need a person: a job that failed after its retries, or a facility with no
--                  owner and no automated task (stalled). Resolved automatically or by an administrator.

CREATE TABLE facility_events (
  id              bigserial PRIMARY KEY,
  application_id  uuid NOT NULL REFERENCES applications(id),
  event           text NOT NULL,
  stage           text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key      text UNIQUE,
  occurred_at     timestamptz NOT NULL,
  dispatched_at   timestamptz
);
CREATE INDEX facility_events_pending ON facility_events (id) WHERE dispatched_at IS NULL;
CREATE INDEX facility_events_app ON facility_events (application_id, id);

CREATE TABLE autopilot_jobs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL,
  application_id   uuid REFERENCES applications(id),
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','RUNNING','SUCCEEDED','FAILED','DEAD','CANCELLED')),
  attempts         int NOT NULL DEFAULT 0,
  max_attempts     int NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 50),
  next_run_at      timestamptz NOT NULL,
  lease_until      timestamptz,
  last_error       text,
  result           jsonb,
  source_event_id  bigint REFERENCES facility_events(id),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  completed_at     timestamptz
);
CREATE INDEX autopilot_jobs_due ON autopilot_jobs (next_run_at) WHERE status IN ('PENDING','FAILED');
CREATE INDEX autopilot_jobs_running ON autopilot_jobs (lease_until) WHERE status = 'RUNNING';
CREATE INDEX autopilot_jobs_app ON autopilot_jobs (application_id);

CREATE TABLE autopilot_job_attempts (
  id           bigserial PRIMARY KEY,
  job_id       uuid NOT NULL REFERENCES autopilot_jobs(id),
  attempt      int NOT NULL,
  started_at   timestamptz NOT NULL,
  finished_at  timestamptz NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('SUCCEEDED','FAILED','INTERRUPTED')),
  error        text,
  result       jsonb,
  UNIQUE (job_id, attempt)
);

CREATE TABLE autopilot_alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('JOB_DEAD','STALLED','UNASSIGNED')),
  application_id  uuid REFERENCES applications(id),
  job_id          uuid REFERENCES autopilot_jobs(id),
  stage           text,
  message         text NOT NULL,
  dedupe_key      text NOT NULL UNIQUE,
  raised_at       timestamptz NOT NULL,
  resolved_at     timestamptz,
  resolved_by     uuid REFERENCES staff(id),
  resolution      text
);
CREATE INDEX autopilot_alerts_open ON autopilot_alerts (raised_at) WHERE resolved_at IS NULL;
