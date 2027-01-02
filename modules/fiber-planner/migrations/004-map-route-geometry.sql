-- A route's image-local bends are presentation geometry, not optical connections.
-- Occurrence IDs stay in JSON so route editing never silently deletes this geometry.
CREATE TABLE fiber_planner_map_routes (
 map_id uuid NOT NULL,
 route_id uuid NOT NULL,
 company_id text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 route_revision integer NOT NULL CHECK(route_revision>0),
 segments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(segments)='array' AND jsonb_array_length(segments)<=500),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(map_id,route_id),
 FOREIGN KEY(map_id,company_id) REFERENCES fiber_planner_maps(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE CASCADE
);
CREATE INDEX fiber_map_routes_route ON fiber_planner_map_routes(route_id);
