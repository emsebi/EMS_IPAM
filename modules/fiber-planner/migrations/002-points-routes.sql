-- Canonical physical points and reusable ordered routes; no optical connectivity.
CREATE TABLE fiber_planner_points (
 id uuid PRIMARY KEY,
 company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 64),
 name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
 kind text NOT NULL CHECK (kind IN ('manhole','closure','odc','odf','rack','building','waypoint','pole','duct','slack','endpoint','splitter','other')),
 location text NOT NULL DEFAULT '' CHECK (char_length(location)<=500),
 status text NOT NULL CHECK (status IN ('planned','as-built','unknown')),
 notes text NOT NULL DEFAULT '' CHECK (char_length(notes)<=4000),
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,code), UNIQUE(id,company_id)
);
CREATE TABLE fiber_planner_routes (
 id uuid PRIMARY KEY,
 company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 64),
 name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
 notes text NOT NULL DEFAULT '' CHECK (char_length(notes)<=4000),
 allow_repeated_points boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,code), UNIQUE(id,company_id)
);
CREATE TABLE fiber_planner_route_steps (
 id uuid PRIMARY KEY,
 route_id uuid NOT NULL,
 company_id text NOT NULL,
 position integer NOT NULL CHECK(position>=0),
 point_id uuid NOT NULL,
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 UNIQUE(route_id,position) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX fiber_route_steps_point ON fiber_planner_route_steps(point_id);
CREATE UNIQUE INDEX fiber_cable_company_identity ON fiber_planner_cables(id,company_id);
CREATE TABLE fiber_planner_route_cables (
 route_id uuid NOT NULL,
 company_id text NOT NULL,
 cable_id uuid NOT NULL,
 PRIMARY KEY(route_id,cable_id),
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE RESTRICT
);
