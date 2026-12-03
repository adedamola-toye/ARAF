-- Team Lead coverage (Dec 2026): a Team Lead covers one or more states (regions[]) and, optionally, named teams.
-- With no team named, the Team Lead covers every Relationship Manager in those states. A Team Lead named for the
-- RM's exact team is still preferred over a state-wide one.
ALTER TABLE role_assignments ADD COLUMN IF NOT EXISTS teams text[] NOT NULL DEFAULT '{}';
-- Existing Team Leads keep exactly the team they had.
UPDATE role_assignments SET teams = ARRAY[team] WHERE role = 'TEAM_LEAD' AND team IS NOT NULL AND cardinality(teams) = 0;
