-- Repair merchant-line cases already sitting at Unit Head without the Merchant Officer Head review.
--
-- Version 4 of a retail workflow omitted MO_HEAD_REVIEW from its route, so cases from the Merchant Officer line
-- could move straight from the initiator to Unit Head. New routing forces the Head stage; this moves any case
-- still waiting at Unit Head with no valid Head endorsement back to the Head, keeping the same request and task.

WITH skipped AS (
  SELECT t.id AS task_id,
         t.application_id,
         a.ref,
         t.assignee_id AS previous_assignee,
         COALESCE(
           (SELECT ol.manager_id
              FROM org_links ol
             WHERE ol.relation = 'MO_HEAD'
               AND ol.staff_id = CASE
                 WHEN a.initiator_role = 'MERCHANT_OFFICER_LEAD' THEN a.initiator_id
                 ELSE COALESCE(
                   a.endorser_id,
                   (SELECT ml.manager_id FROM org_links ml
                     WHERE ml.staff_id = a.initiator_id AND ml.relation = 'MO_LEAD'
                     ORDER BY ml.set_at DESC LIMIT 1)
                 )
               END
             LIMIT 1),
           (SELECT ra.staff_id
              FROM role_assignments ra
              JOIN staff hs ON hs.id = ra.staff_id AND hs.status = 'ACTIVE'
             WHERE ra.role = 'MERCHANT_OFFICER_HEAD' AND ra.active
             ORDER BY ra.granted_at, ra.staff_id
             LIMIT 1)
         ) AS head_id
    FROM tasks t
    JOIN applications a ON a.id = t.application_id
   WHERE t.status = 'OPEN'
     AND t.stage = 'UNIT_HEAD_REVIEW'
     AND a.stage = 'UNIT_HEAD_REVIEW'
     AND a.initiator_role IN ('MERCHANT_OFFICER', 'MERCHANT_OFFICER_LEAD')
     AND NOT EXISTS (
       SELECT 1 FROM decisions d
        WHERE d.application_id = a.id
          AND d.stage = 'MO_HEAD_REVIEW'
          AND d.invalidated_at IS NULL
          AND d.action IN ('ENDORSE', 'APPROVE', 'PROCEED')
     )
),
updated_apps AS (
  UPDATE applications a
     SET stage = 'MO_HEAD_REVIEW',
         mo_head_id = COALESCE(s.head_id, a.mo_head_id),
         lock_version = lock_version + 1,
         updated_at = now()
    FROM skipped s
   WHERE a.id = s.application_id
  RETURNING a.id
),
updated_tasks AS (
  UPDATE tasks t
     SET stage = 'MO_HEAD_REVIEW',
         assignee_role = 'MERCHANT_OFFICER_HEAD',
         assignee_id = s.head_id,
         assigned_at = CASE WHEN s.head_id IS NOT NULL THEN now() ELSE NULL END,
         required_action = 'Merchant Officer Head review: endorse, return or decline',
         assignment_note = 'Restored: the Merchant Officer Head review must precede the Unit Head review.'
    FROM skipped s
   WHERE t.id = s.task_id
  RETURNING t.id AS task_id, s.application_id, s.ref, s.previous_assignee, s.head_id
),
log_assign AS (
  INSERT INTO assignment_changes (task_id, from_staff_id, to_staff_id, method, eligible_pool, changed_by, changed_at)
  SELECT task_id,
         previous_assignee,
         head_id,
         'ROUTING_REPAIR',
         CASE WHEN head_id IS NULL THEN '[]'::jsonb
              ELSE jsonb_build_array(jsonb_build_object('id', head_id, 'role', 'MERCHANT_OFFICER_HEAD')) END,
         NULL,
         now()
    FROM updated_tasks
)
INSERT INTO audit_events (occurred_at, actor_role, action, outcome, application_id, stage, reason, assignment_from, assignment_to, details)
SELECT now(),
       'SYSTEM',
       'TASK_REASSIGNED',
       'SUCCESS',
       application_id,
       'MO_HEAD_REVIEW',
       'Merchant Officer Head review restored: the request had moved to Unit Head without the Head review.',
       previous_assignee,
       head_id,
       jsonb_build_object('taskId', task_id, 'method', 'ROUTING_REPAIR', 'ref', ref)
  FROM updated_tasks;
