-- The document reader is presented to staff as "ARAF document reader" (it still uses an AI provider, as the
-- switch's note says).
UPDATE feature_switches SET label = 'ARAF document reader' WHERE key = 'AI_DOCUMENT_READER';
