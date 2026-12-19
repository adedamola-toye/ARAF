-- ARAF works out affordability from the bank statements instead of figures typed by the RM. Off until turned on.
INSERT INTO feature_switches (key, label, enabled, note) VALUES
  ('ARAF_STATEMENT_DSR', 'ARAF calculates affordability from statements', false, 'Income, existing loan repayments and the cap turnover come from ARAF''s reading of the bank statements. Submission waits until the DSR is ready.')
ON CONFLICT DO NOTHING;
