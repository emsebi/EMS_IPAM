-- Geographic positions are separate from normalized image placements.
CREATE TABLE fiber_planner_geo_points (
 point_id uuid PRIMARY KEY,
 company_id text NOT NULL,
 latitude double precision NOT NULL CHECK(latitude BETWEEN -85.05112878 AND 85.05112878),
 longitude double precision NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE CASCADE
);
CREATE INDEX fiber_geo_company ON fiber_planner_geo_points(company_id);
