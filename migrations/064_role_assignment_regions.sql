-- A role can cover more than one state. `region` remains the primary/first state for existing code and displays;
-- `regions` holds the complete scope used by routing and supervision.
ALTER TABLE role_assignments ADD COLUMN regions text[] NOT NULL DEFAULT '{}';
UPDATE role_assignments SET regions = ARRAY[region] WHERE region IS NOT NULL AND regions = '{}';
