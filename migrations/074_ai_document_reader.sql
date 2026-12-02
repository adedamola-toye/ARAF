-- AI document reader: ARAF reads every uploaded document on a facility, one after the other, with Claude.
--
-- Each reading is a suggestion for the officer to check against the document: what the document appears to be,
-- whether it matches the category it was uploaded under, the key details it shows and anything that looks wrong.
-- A reading never verifies a document, changes a status, approves anything or blocks a facility.
--
-- Documents are sent to the AI provider only while the Super Admin switch AI_DOCUMENT_READER is on (off by
-- default) and a provider key is configured on the server.

CREATE TABLE document_readings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id   uuid NOT NULL REFERENCES applications(id),
  document_id      uuid NOT NULL UNIQUE REFERENCES documents(id),
  document_version int NOT NULL,
  position         int NOT NULL,
  status           text NOT NULL CHECK (status IN ('READ','SKIPPED','FAILED')),
  detected_type    text,
  matches_category boolean,
  summary          text,
  fields           jsonb NOT NULL DEFAULT '[]'::jsonb,
  issues           jsonb NOT NULL DEFAULT '[]'::jsonb,
  skip_reason      text,
  attempts         int NOT NULL DEFAULT 1,
  model            text,
  input_tokens     int,
  output_tokens    int,
  read_at          timestamptz NOT NULL
);
CREATE INDEX document_readings_app ON document_readings (application_id, position);

-- The cross-document check that follows each reading pass (names, amounts, dates and accounts that disagree).
CREATE TABLE facility_document_reviews (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id   uuid NOT NULL REFERENCES applications(id),
  documents_read   int NOT NULL,
  summary          text NOT NULL,
  findings         jsonb NOT NULL DEFAULT '[]'::jsonb,
  model            text,
  input_tokens     int,
  output_tokens    int,
  created_at       timestamptz NOT NULL
);
CREATE INDEX facility_document_reviews_app ON facility_document_reviews (application_id, created_at DESC);

INSERT INTO feature_switches (key, label, enabled, note) VALUES
  ('AI_DOCUMENT_READER', 'AI document reader', false,
   'When on, ARAF sends each uploaded facility document to the AI provider (Anthropic Claude) to read it, then checks the documents against each other. Readings are suggestions for officers; nothing is approved or blocked by them.')
ON CONFLICT DO NOTHING;
