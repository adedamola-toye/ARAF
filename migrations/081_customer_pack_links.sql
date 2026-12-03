-- Customer pack links (Dec 2026): the offer letter, GSI form and Remita sheet are e-mailed to the customer with a
-- personal link. The customer downloads them, uploads signed copies and submits; the request returns to the RM's
-- queue. Only an HMAC of the link token is stored. A link expires, is replaced when the pack is re-sent, and closes
-- once the pack leaves offer preparation.
CREATE TABLE IF NOT EXISTS customer_pack_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES applications(id),
  version_id      uuid NOT NULL,
  token_hash      text NOT NULL UNIQUE,
  email           text NOT NULL,
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL,
  first_opened_at timestamptz,
  submitted_at    timestamptz,
  revoked_at      timestamptz
);
CREATE INDEX IF NOT EXISTS customer_pack_links_app_idx ON customer_pack_links(application_id, created_at DESC);
