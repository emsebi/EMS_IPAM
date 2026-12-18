-- A panel keeps its identity and port layout when its labels change.
-- Existing panels start at revision 1; existing migrations and links are untouched.
ALTER TABLE fiber_planner_panels
 ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision>0);
