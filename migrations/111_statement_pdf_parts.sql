-- Oversized statement PDFs are split into parts before Periculum submission (vendor subscription page limits).
-- Each part is a normal fi_statements row linked to the same document; page_count/part_storage_key record how it
-- was split. Additive only.
ALTER TABLE fi_statements ADD COLUMN IF NOT EXISTS part_index int NOT NULL DEFAULT 1;
ALTER TABLE fi_statements ADD COLUMN IF NOT EXISTS part_count int NOT NULL DEFAULT 1;
ALTER TABLE fi_statements ADD COLUMN IF NOT EXISTS page_count int;
ALTER TABLE fi_statements ADD COLUMN IF NOT EXISTS part_storage_key text;
ALTER TABLE fi_statements ADD COLUMN IF NOT EXISTS split_from uuid REFERENCES fi_statements(id);
