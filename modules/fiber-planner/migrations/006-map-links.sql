-- Explicit map navigation anchors, never optical connectivity.
CREATE TABLE fiber_planner_map_links (
 id uuid PRIMARY KEY,
 company_id text NOT NULL,
 source_map_id uuid NOT NULL,
 source_point_id uuid NOT NULL,
 target_map_id uuid NOT NULL,
 target_point_id uuid NOT NULL,
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(source_map_id<>target_map_id),
 FOREIGN KEY(source_map_id,company_id) REFERENCES fiber_planner_maps(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(target_map_id,company_id) REFERENCES fiber_planner_maps(id,company_id) ON DELETE CASCADE,
 CONSTRAINT fiber_map_link_source_anchor FOREIGN KEY(source_map_id,source_point_id) REFERENCES fiber_planner_placements(map_id,point_id),
 CONSTRAINT fiber_map_link_target_anchor FOREIGN KEY(target_map_id,target_point_id) REFERENCES fiber_planner_placements(map_id,point_id),
 UNIQUE(source_map_id,source_point_id,target_map_id,target_point_id)
);
CREATE INDEX fiber_map_links_target ON fiber_planner_map_links(target_map_id,target_point_id);
