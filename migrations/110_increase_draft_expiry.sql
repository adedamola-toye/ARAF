-- Unsubmitted retail drafts expire after 10 days of inactivity (raised from 3 days, at the bank's request).
-- Published product configurations are immutable, so each product whose latest approved configuration expires
-- drafts sooner receives a new approved version with draftExpiryDays = 10. Products set to never expire
-- (draftExpiryDays is null) are left as they are.
WITH latest AS (
  SELECT DISTINCT ON (product_code) product_code, version, config
    FROM product_configs
   WHERE status = 'APPROVED'
   ORDER BY product_code, effective_from DESC, version DESC
),
target AS (
  SELECT l.product_code,
         l.version AS previous_version,
         l.config,
         jsonb_set(l.config, '{draftExpiryDays}', to_jsonb(10)) AS new_config
    FROM latest l
   WHERE jsonb_typeof(l.config -> 'draftExpiryDays') = 'number'
     AND (l.config ->> 'draftExpiryDays')::int < 10
),
next_version AS (
  SELECT product_code, max(version) + 1 AS version
    FROM product_configs
   GROUP BY product_code
)
INSERT INTO product_configs (product_code, version, status, config, effective_from, reason, proposed_at, decided_at, decision_note, published_via, previous_version, changes)
SELECT t.product_code,
       n.version,
       'APPROVED',
       t.new_config,
       now(),
       'Unsubmitted retail drafts now expire after 10 days instead of 3 days (bank instruction, December 2026).',
       now(),
       now(),
       'Applied by database migration 110: raised draft expiry to 10 days.',
       'DIRECT',
       t.previous_version,
       jsonb_build_array(jsonb_build_object(
         'path', 'draftExpiryDays',
         'section', 'general',
         'label', 'Unsubmitted drafts expire after (days)',
         'from', t.config ->> 'draftExpiryDays',
         'to', '10'
       ))
  FROM target t
  JOIN next_version n USING (product_code);
