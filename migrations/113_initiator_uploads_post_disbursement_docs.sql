-- After Disbursement Officer 2 approves the initial disbursement, the initiator (not the PDO) uploads the
-- post-disbursement documents. Move any in-flight requests that are still sitting at PDO_REVIEW before the initiator
-- has uploaded or submitted anything back to the initiator at POST_DISBURSEMENT_DOCS. Requests where documents or a
-- submission are already waiting for the PDO's verification are left with the PDO.
WITH target AS (
  SELECT t.id AS task_id,
         a.id AS app_id,
         a.initiator_role,
         a.initiator_id
    FROM tasks t
    JOIN applications a ON a.id = t.application_id
   WHERE t.status = 'OPEN'
     AND t.stage = 'PDO_REVIEW'
     AND a.workflow = 'RETAIL'
     AND NOT EXISTS (
       SELECT 1 FROM post_disbursement_submissions p
        WHERE p.application_id = a.id AND p.outcome IS NULL
     )
     AND NOT EXISTS (
       SELECT 1 FROM documents d
        WHERE d.application_id = a.id
          AND d.category IN ('ASSET_DELIVERY_FORM', 'TRANSACTION_RECEIPT')
          AND d.superseded_at IS NULL
          AND d.scan_status = 'CLEAN'
     )
)
UPDATE tasks t
   SET stage = 'POST_DISBURSEMENT_DOCS',
       assignee_role = target.initiator_role,
       assignee_id = target.initiator_id,
       required_action = 'SUBMIT_POST_DISBURSEMENT',
       assignment_note = 'Initial disbursement completed. Upload the asset delivery form and transaction receipt for verification.',
       assigned_at = now()
  FROM target
 WHERE t.id = target.task_id;

UPDATE applications a
   SET stage = 'POST_DISBURSEMENT_DOCS'
  FROM tasks t
 WHERE t.application_id = a.id
   AND t.status = 'OPEN'
   AND t.stage = 'POST_DISBURSEMENT_DOCS'
   AND a.stage = 'PDO_REVIEW';
