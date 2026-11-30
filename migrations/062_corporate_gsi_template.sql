-- Corporate GSI mandate form, uploaded once by a Super Admin. ARAF copies it into every
-- limited-company case after final approval; the signed copy is still uploaded per case.
ALTER TABLE document_settings
  ADD COLUMN corporate_gsi_storage_key text,
  ADD COLUMN corporate_gsi_filename text,
  ADD COLUMN corporate_gsi_uploaded_by uuid REFERENCES staff(id),
  ADD COLUMN corporate_gsi_uploaded_at timestamptz;
