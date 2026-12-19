-- The one-step request journey is switched on (bank's instruction, Dec 2026). A Super Admin can turn it off in
-- Feature controls; the full form stays available at ?classic=1.
UPDATE feature_switches SET enabled = true, updated_at = now() WHERE key = 'ARAF_JOURNEY';
