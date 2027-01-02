-- Physical placement of already-recorded splices. No optical edge is inferred
-- and no existing table, connection, permission or migration is rewritten.
CREATE TABLE fiber_planner_cassettes (
 id uuid PRIMARY KEY, company_id text NOT NULL, point_id uuid NOT NULL,
 code text NOT NULL CHECK(char_length(code) BETWEEN 1 AND 64),
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
 capacity integer NOT NULL CHECK(capacity BETWEEN 1 AND 288),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 UNIQUE(id,company_id,point_id), UNIQUE(point_id,code)
);
CREATE TABLE fiber_planner_splice_positions (
 link_id uuid PRIMARY KEY, company_id text NOT NULL, point_id uuid NOT NULL,
 cassette_id uuid, position integer CHECK(position BETWEEN 1 AND 288),
 revision integer NOT NULL CHECK(revision>0),
 CHECK((cassette_id IS NULL) = (position IS NULL)),
 FOREIGN KEY(link_id,company_id) REFERENCES fiber_planner_optical_links(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(cassette_id,company_id,point_id) REFERENCES fiber_planner_cassettes(id,company_id,point_id) ON DELETE RESTRICT,
 UNIQUE(cassette_id,position)
);
CREATE FUNCTION fiber_planner_check_splice_position() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM fiber_planner_optical_links WHERE id=NEW.link_id AND company_id=NEW.company_id AND point_id=NEW.point_id AND kind='splice') THEN
  RAISE EXCEPTION 'A cassette position requires a splice at the same point' USING ERRCODE='23514';
 END IF;
 IF NEW.cassette_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM fiber_planner_cassettes WHERE id=NEW.cassette_id AND company_id=NEW.company_id AND point_id=NEW.point_id AND capacity>=NEW.position) THEN
  RAISE EXCEPTION 'Cassette position is outside capacity or scope' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fiber_splice_position_guard BEFORE INSERT OR UPDATE ON fiber_planner_splice_positions
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_check_splice_position();
