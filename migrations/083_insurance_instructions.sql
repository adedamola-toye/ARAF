-- Takaful insurance after final approval: ARAF shows the initiator the debit and transfer instruction and the
-- initiator confirms on the platform once done. ARAF does not move money (no core banking connection).
-- Rates are in basis points of the approved amount; the remainder goes to the remainder account.
CREATE TABLE IF NOT EXISTS insurance_settings (
  id                       int PRIMARY KEY CHECK (id = 1),
  enabled                  boolean NOT NULL DEFAULT true,
  total_bp                 int NOT NULL CHECK (total_bp BETWEEN 0 AND 10000),
  partner_bp               int NOT NULL CHECK (partner_bp BETWEEN 0 AND 10000),
  collections_account_no   text NOT NULL,
  collections_account_name text NOT NULL,
  partner_account_name     text NOT NULL,
  partner_bank             text NOT NULL,
  partner_account_no       text NOT NULL,
  remainder_account_no     text NOT NULL,
  narration_prefix         text NOT NULL,
  updated_by               uuid REFERENCES staff(id),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (partner_bp <= total_bp)
);
INSERT INTO insurance_settings (id, total_bp, partner_bp, collections_account_no, collections_account_name, partner_account_name, partner_bank, partner_account_no, remainder_account_no, narration_prefix)
VALUES (1, 100, 50, '001NGN2202770007', 'Wakeel Insurance Collections Account', 'NOOR TAKAFUL INSURANCE LIMITED', 'The Alternative Bank', '0500642095', '0514455401', 'Takaful ifo')
ON CONFLICT (id) DO NOTHING;
