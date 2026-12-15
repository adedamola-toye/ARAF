-- Insurance desk (Dec 2026): when the desk finds no money in the customer's AltBank account to debit the Takaful
-- insurance, the request is stepped down (suspended) until the customer funds it. Recorded separately from other
-- suspensions so confirming the insurance lifts only this hold.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS insurance_no_funds_at timestamptz;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS insurance_no_funds_by uuid REFERENCES staff(id);
