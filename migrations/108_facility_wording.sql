-- Islamic bank wording: "facility", never "loan", in what staff read. Analysis now runs at submission.
UPDATE feature_switches
   SET note = 'Income, existing facility repayments and the cap turnover come from ARAF''s reading of the bank statements, analysed when the RM submits. The request goes to the Team Lead once the ARAF credit memo is ready.',
       updated_at = now()
 WHERE key = 'ARAF_STATEMENT_DSR';
