-- Disbursement booking details captured by Disbursement Officer 2 for every facility.
-- One record per request; the operational fields are kept separately from the facility/disbursement amounts.
CREATE TABLE booking_details (
  application_id                uuid PRIMARY KEY REFERENCES applications(id),
  branch_name                   text NOT NULL,
  branch_code                   text NOT NULL,
  rm_name                       text NOT NULL,
  dao_code                      text NOT NULL,
  disbursement_ledger_account   text NOT NULL,
  ledger_account_number         text NOT NULL,
  repayment_method              text NOT NULL CHECK (repayment_method IN ('MONTHLY','QUARTERLY','WEEKLY')),
  recorded_by                   uuid REFERENCES staff(id),
  recorded_at                   timestamptz NOT NULL
);
