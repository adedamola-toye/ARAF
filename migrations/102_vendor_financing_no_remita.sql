-- Vendor financing no longer requires the Remita mandate or evidence of its activation (Dec 2026).
-- Remove both from saved vendor financing closing checklists; every other item keeps its order and setting.
-- A Super Admin can add either back under the checklist settings. Documents already uploaded are kept.
UPDATE closing_checklists AS c
SET items = coalesce((
  SELECT jsonb_agg(e.elem ORDER BY e.ord)
  FROM jsonb_array_elements(c.items) WITH ORDINALITY AS e(elem, ord)
  WHERE e.elem->>'code' NOT IN ('REMITA_MANDATE', 'REMITA_ACTIVATION_EVIDENCE')
), '[]'::jsonb)
WHERE c.product_code IN ('VENDOR_FINANCING', 'VENDOR_FINANCING:BUSINESS_OWNER')
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.items) AS e(elem) WHERE e.elem->>'code' IN ('REMITA_MANDATE', 'REMITA_ACTIVATION_EVIDENCE'));
