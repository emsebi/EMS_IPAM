-- An explicitly recorded open fibre at one intermediate occurrence of a cable.
-- Never create a splice, route, or endpoint from map geometry.
CREATE TABLE fiber_planner_midspan_cuts (
 id uuid PRIMARY KEY,
 company_id text NOT NULL,
 point_id uuid NOT NULL,
 cable_id uuid NOT NULL,
 route_id uuid NOT NULL,
 step_id uuid NOT NULL,
 route_revision integer NOT NULL CHECK(route_revision>0),
 core integer NOT NULL CHECK(core>0),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(step_id) REFERENCES fiber_planner_route_steps(id) ON DELETE RESTRICT,
 UNIQUE(cable_id,step_id,core)
);
CREATE INDEX fiber_midspan_point ON fiber_planner_midspan_cuts(company_id,point_id);
CREATE INDEX fiber_midspan_cable ON fiber_planner_midspan_cuts(company_id,cable_id,core);
