-- Restore the Merchant Officer Head review on the Vendor Financing CX route.
--
-- Version 4 of the Vendor Financing workflow removed MO_HEAD_REVIEW from the CX route, so requests from the
-- Merchant Officer line (Merchant Officer and Merchant Officer Lead) went straight to the Unit Head. The Head
-- review is fixed by nature for that line (see src/lib/approval-workflow.ts), so the active configuration is
-- republished with the stage restored. Requests keep the workflow version pinned at their submission; live
-- routing now adds the Head stage for merchant-line requests even where a pinned version omits it.

WITH latest AS (
  SELECT id, version, definition
    FROM approval_workflows
   WHERE product_code = 'VENDOR_FINANCING'
   ORDER BY version DESC
   LIMIT 1
), corrected AS (
  SELECT latest.*,
         CASE
           WHEN jsonb_typeof(latest.definition->'routes'->'cx') <> 'array' THEN NULL
           WHEN EXISTS (
             SELECT 1 FROM jsonb_array_elements(latest.definition->'routes'->'cx') e
              WHERE e->>'stage' = 'MO_HEAD_REVIEW'
           ) THEN NULL
           ELSE jsonb_set(
             latest.definition,
             '{routes,cx}',
             jsonb_build_array(jsonb_build_object('stage', 'MO_HEAD_REVIEW', 'minKobo', NULL, 'maxKobo', NULL))
               || (latest.definition->'routes'->'cx'),
             false
           )
         END AS fixed_definition
    FROM latest
   WHERE coalesce(latest.definition->>'schema', '') = '2'
)
INSERT INTO approval_workflows (product_code, version, definition, previous_id, previous_definition, changes, reason, published_role, published_at)
SELECT 'VENDOR_FINANCING',
       version + 1,
       fixed_definition,
       id,
       definition,
       '[{"kind":"ADDED","text":"CX route: Merchant Officer Head review restored."}]'::jsonb,
       'Restore the Merchant Officer Head review on the Vendor Financing CX route: requests from the Merchant Officer line are reviewed by their Head (fixed by nature).',
       'SYSTEM',
       now()
  FROM corrected
 WHERE fixed_definition IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM approval_workflows w
      WHERE w.product_code = 'VENDOR_FINANCING' AND w.version = corrected.version + 1
   );
