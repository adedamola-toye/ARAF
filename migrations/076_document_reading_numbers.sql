-- Full account numbers, BVNs and other long numbers read from a document, kept encrypted so officers on the
-- facility can reveal them (audited) to check them before disbursement. The plain columns keep the last 4 only.
ALTER TABLE document_readings ADD COLUMN numbers_enc text;
