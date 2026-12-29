-- Restore retail drafts that were auto-expired under the old 3-day inactivity rule but are still within the new
-- 10-day draft expiry window (e.g. ARAF-2026-001311, expired 2026-12-27 after creation on 2026-12-23).
-- Only products whose current approved configuration expires drafts in 10+ days are restored; drafts that would
-- still be expired today under the new rule are left expired.
WITH target AS (
  SELECT a.id,
         a.expired_at,
         (
           SELECT (c.config ->> 'draftExpiryDays')::int
             FROM product_configs c
            WHERE c.product_code = a.product_code
              AND c.status = 'APPROVED'
              AND jsonb_typeof(c.config -> 'draftExpiryDays') = 'number'
            ORDER BY c.effective_from DESC, c.version DESC
            LIMIT 1
         ) AS expiry_days
    FROM applications a
   WHERE a.workflow = 'RETAIL'
     AND a.stage = 'EXPIRED'
     AND a.status = 'EXPIRED'
     AND a.expired_at IS NOT NULL
)
UPDATE applications a
   SET stage = 'DRAFT',
       status = 'DRAFT',
       expired_at = NULL,
       updated_at = now()
  FROM target t
 WHERE a.id = t.id
   AND t.expiry_days >= 10
   -- The old rule expired a draft 3 days after its last activity: last activity = expired_at - 3 days.
   -- Under the new rule it is still live when now < last activity + expiry_days.
   AND t.expired_at > now() - (t.expiry_days - 3) * interval '1 day';
