-- Add explicit face evidence without assigning a side to legacy terminations.
-- An absent row means unknown; changing back to unknown retains the revision.
CREATE TABLE fiber_planner_termination_faces (
 link_id uuid PRIMARY KEY,
 company_id text NOT NULL,
 face text NOT NULL CHECK(face IN ('unknown','front','rear')),
 revision integer NOT NULL CHECK(revision>0),
 FOREIGN KEY(link_id,company_id) REFERENCES fiber_planner_optical_links(id,company_id) ON DELETE CASCADE
);
