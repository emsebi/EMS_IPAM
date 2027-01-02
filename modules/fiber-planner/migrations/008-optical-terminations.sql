-- First practical optical increment: explicit whole-route cable ends and numbered panels.
CREATE TABLE fiber_planner_panels (
 id uuid PRIMARY KEY, company_id text NOT NULL, point_id uuid NOT NULL,
 code text NOT NULL CHECK(char_length(code) BETWEEN 1 AND 64),
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
 adapters integer NOT NULL CHECK(adapters BETWEEN 1 AND 288),
 duplex boolean NOT NULL,
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 UNIQUE(id,company_id), UNIQUE(point_id,code)
);
CREATE TABLE fiber_planner_optical_links (
 id uuid PRIMARY KEY, group_id uuid NOT NULL, company_id text NOT NULL, point_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('splice','termination')),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 UNIQUE(id,company_id)
);
CREATE INDEX fiber_optical_links_point ON fiber_planner_optical_links(point_id);
CREATE TABLE fiber_planner_optical_ends (
 link_id uuid NOT NULL, company_id text NOT NULL, side text NOT NULL CHECK(side IN ('a','b')),
 cable_id uuid, route_id uuid, step_id uuid, route_revision integer,
 end_side text CHECK(end_side IN ('start','end')), core integer CHECK(core>0),
 panel_id uuid, port integer CHECK(port>0),
 PRIMARY KEY(link_id,side),
 FOREIGN KEY(link_id,company_id) REFERENCES fiber_planner_optical_links(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(step_id) REFERENCES fiber_planner_route_steps(id) ON DELETE RESTRICT,
 FOREIGN KEY(panel_id,company_id) REFERENCES fiber_planner_panels(id,company_id) ON DELETE RESTRICT,
 CHECK ((cable_id IS NOT NULL AND route_id IS NOT NULL AND step_id IS NOT NULL AND route_revision IS NOT NULL AND end_side IS NOT NULL AND core IS NOT NULL AND panel_id IS NULL AND port IS NULL)
 OR (panel_id IS NOT NULL AND port IS NOT NULL AND cable_id IS NULL AND route_id IS NULL AND step_id IS NULL AND route_revision IS NULL AND end_side IS NULL AND core IS NULL)),
 UNIQUE(cable_id,end_side,core), UNIQUE(panel_id,port)
);
