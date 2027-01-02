-- Administrative assignment of a specific physical core, independent of optical topology.
CREATE TABLE fiber_planner_core_reservations (
 id uuid PRIMARY KEY,
 company_id text NOT NULL,
 cable_id uuid NOT NULL,
 core integer NOT NULL CHECK(core BETWEEN 1 AND 10000),
 purpose text NOT NULL CHECK(char_length(btrim(purpose)) BETWEEN 1 AND 160),
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE RESTRICT,
 UNIQUE(cable_id,core)
);
