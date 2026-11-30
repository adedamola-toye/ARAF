-- The Kafala bond (guarantor undertaking) is now part of the vendor-financing closing pack.
-- Cases with no saved checklist pick it up from the code defaults; this backfills any vendor-financing
-- checklist a Super Admin saved before the requirement existed. Idempotent: rows that already list
-- KAFALA_BOND are left untouched. It is placed after UNDATED_CHEQUES (before the domiciliation undertaking).
UPDATE closing_checklists AS c
SET items = (
  SELECT jsonb_agg(x.elem ORDER BY x.ord)
  FROM (
    SELECT e.elem, e.ord::numeric AS ord
    FROM jsonb_array_elements(c.items) WITH ORDINALITY AS e(elem, ord)
    UNION ALL
    SELECT '{"code":"KAFALA_BOND","required":true}'::jsonb,
           COALESCE(
             (
               SELECT e2.ord::numeric
               FROM jsonb_array_elements(c.items) WITH ORDINALITY AS e2(elem, ord)
               WHERE e2.elem->>'code' = 'UNDATED_CHEQUES'
               LIMIT 1
             ),
             (SELECT max(e3.ord)::numeric + 1 FROM jsonb_array_elements(c.items) WITH ORDINALITY AS e3(elem, ord)),
             0
           ) + 0.5
  ) AS x
)
WHERE c.product_code IN ('VENDOR_FINANCING', 'VENDOR_FINANCING:BUSINESS_OWNER')
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(c.items) AS e(elem) WHERE e.elem->>'code' = 'KAFALA_BOND'
  );
