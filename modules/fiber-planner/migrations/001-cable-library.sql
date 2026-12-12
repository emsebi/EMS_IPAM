-- Fiber-owned storage only; company identity is referenced, never duplicated.
CREATE TABLE fiber_planner_cables (
 id uuid PRIMARY KEY,
 company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
 code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 64),
 name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
 fiber_type text NOT NULL CHECK (fiber_type IN ('SM','MM')),
 route_color text NOT NULL CHECK (route_color ~ '^#[0-9a-f]{6}$'),
 notes text NOT NULL DEFAULT '' CHECK (char_length(notes)<=4000),
 profile jsonb NOT NULL CHECK (jsonb_typeof(profile)='object'),
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,code)
);
