-- Partial route occupancy is planning data, never an optical connection.
-- Keep occurrence pairs as evidence when route order changes; require review.
CREATE TABLE fiber_planner_route_section_versions (
 route_id uuid PRIMARY KEY,
 company_id text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 route_revision integer NOT NULL CHECK(route_revision>0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE CASCADE
);
CREATE TABLE fiber_planner_route_cable_sections (
 route_id uuid NOT NULL,
 company_id text NOT NULL,
 cable_id uuid NOT NULL,
 segments jsonb NOT NULL CHECK(jsonb_typeof(segments)='array' AND jsonb_array_length(segments) BETWEEN 1 AND 499),
 PRIMARY KEY(route_id,cable_id),
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE RESTRICT
);
