-- Altphones sales follow the approval route configured in Approval workflows (Dec 2026). The version in force at
-- submission is recorded on the sale so a later change never re-routes it. Sales submitted before this have none
-- and keep the original route (BPM for Smile Associate sales, then Product Manager, then Unit Head).
ALTER TABLE altphones_applications ADD COLUMN IF NOT EXISTS workflow_version_id uuid REFERENCES approval_workflows(id);
