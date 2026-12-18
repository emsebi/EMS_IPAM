-- Image-local presentation only; canonical points and optical identity remain separate.
CREATE TABLE fiber_planner_maps (
 id uuid PRIMARY KEY,
 company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 code text NOT NULL CHECK(char_length(code) BETWEEN 1 AND 64),
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
 notes text NOT NULL DEFAULT '' CHECK(char_length(notes)<=4000),
 coordinate_system text NOT NULL DEFAULT 'image-normalized' CHECK(coordinate_system='image-normalized'),
 background jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,code), UNIQUE(id,company_id)
);
CREATE TABLE fiber_planner_placements (
 id uuid PRIMARY KEY,
 map_id uuid NOT NULL,
 company_id text NOT NULL,
 point_id uuid NOT NULL,
 x double precision NOT NULL CHECK(x>=0 AND x<=1),
 y double precision NOT NULL CHECK(y>=0 AND y<=1),
 FOREIGN KEY(map_id,company_id) REFERENCES fiber_planner_maps(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 UNIQUE(map_id,point_id)
);
CREATE INDEX fiber_placements_point ON fiber_planner_placements(point_id);
