-- Indicina business checks (Spool API): CAC, TIN, BVN identity and credit bureau for business requests.
-- Off unless INDICINA_ENABLED=true. Additive. The checks inform the credit decision; they never decide it.

ALTER TABLE integration_credentials DROP CONSTRAINT IF EXISTS integration_credentials_provider_check;
ALTER TABLE integration_credentials ADD CONSTRAINT integration_credentials_provider_check CHECK (provider IN ('PERICULUM','INDICINA'));
-- Indicina: the Spool application the checks run under (Periculum leaves it empty).
ALTER TABLE integration_credentials ADD COLUMN IF NOT EXISTS app_ref text;

CREATE TABLE business_checks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id   uuid NOT NULL REFERENCES applications(id),
  check_type       text NOT NULL CHECK (check_type IN ('CAC','TIN','BVN_IDENTITY','CREDIT_BUREAU')),
  subject          text NOT NULL,              -- BUSINESS, PROPRIETOR or DIRECTOR_<position>
  subject_label    text NOT NULL,
  input_hash       text,                       -- HMAC of the RC number or BVN checked (never the value)
  input_last4      text,
  status           text NOT NULL CHECK (status IN ('PENDING','COMPLETED','FAILED','SKIPPED','NEEDS_CUSTOMER')),
  source           text NOT NULL CHECK (source IN ('INDICINA','FIXTURE')),
  session_id       text,                       -- Indicina Spool session
  idempotency_key  uuid NOT NULL DEFAULT gen_random_uuid(),  -- reused on retries: Indicina replays, never re-bills
  attempts         int NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz,
  summary          jsonb,                      -- readable, non-personal outcome (status, counts, matches)
  findings         jsonb,                      -- ARAF's rule results: [{level, text}]
  payload_enc      text,                       -- full provider response, encrypted
  error_category   text,
  error_message    text,
  created_at       timestamptz NOT NULL,
  completed_at     timestamptz,
  superseded_at    timestamptz
);
-- One live check per request, type, subject and input; a changed RC number or BVN gets a new check.
CREATE UNIQUE INDEX business_checks_live_uq ON business_checks(application_id, check_type, subject, coalesce(input_hash, '')) WHERE superseded_at IS NULL;
CREATE INDEX business_checks_due_idx ON business_checks(next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX business_checks_app_idx ON business_checks(application_id, created_at DESC);
CREATE TRIGGER business_checks_no_delete BEFORE DELETE ON business_checks FOR EACH ROW EXECUTE FUNCTION fi_append_only();

-- Every call to Indicina (operation, status, outcome, duration; never personal data or credentials).
CREATE TABLE indicina_api_calls (
  id             bigserial PRIMARY KEY,
  application_id uuid REFERENCES applications(id),
  check_id       uuid REFERENCES business_checks(id),
  operation      text NOT NULL,
  http_status    int,
  outcome        text NOT NULL,
  billable       boolean NOT NULL DEFAULT false,
  source         text NOT NULL,
  duration_ms    int,
  error_category text,
  created_at     timestamptz NOT NULL
);
CREATE INDEX indicina_api_calls_created_idx ON indicina_api_calls(created_at DESC);

-- A credit reviewer moving a request on while a check is open or flagged must say why (shown to the approvers).
CREATE TABLE business_check_acknowledgements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id),
  stage          text NOT NULL,
  staff_id       uuid NOT NULL REFERENCES staff(id),
  reason         text NOT NULL,
  open_items     jsonb NOT NULL,               -- what was open or flagged when the reason was given
  created_at     timestamptz NOT NULL
);
CREATE INDEX business_check_acks_app_idx ON business_check_acknowledgements(application_id, created_at DESC);
