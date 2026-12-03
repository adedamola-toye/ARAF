-- Closing-pack confirmations the initiator ticks (no document): RM pledge to monitor the facility, customer's
-- line of business confirmed on Altmall, customer's undertaking to repay on time. Counted with the closing
-- checklist before disbursement. Unticking deletes the row; both are audited.
CREATE TABLE IF NOT EXISTS closing_confirmations (
  application_id uuid NOT NULL REFERENCES applications(id),
  code           text NOT NULL,
  confirmed_by   uuid NOT NULL REFERENCES staff(id),
  confirmed_at   timestamptz NOT NULL,
  PRIMARY KEY (application_id, code)
);
