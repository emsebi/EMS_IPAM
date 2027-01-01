-- As-built metre records are independent of drawing geometry and optical links.
-- Removing an association keeps the old measurement evidence. Reassigning the
-- cable requires a fresh route revision and explicit review.
CREATE TABLE fiber_planner_cable_span_distances (
 route_id uuid NOT NULL,
 cable_id uuid NOT NULL,
 company_id text NOT NULL,
 route_revision integer NOT NULL CHECK(route_revision>0),
 revision integer NOT NULL CHECK(revision>0),
 spans jsonb NOT NULL CHECK(jsonb_typeof(spans)='array' AND jsonb_array_length(spans) BETWEEN 1 AND 499),
 PRIMARY KEY(route_id,cable_id),
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE CASCADE
);
