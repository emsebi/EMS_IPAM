-- Two independently recorded intermediate cuts may be joined at one point.
-- The two cut sides and ordinary midspan-to-end connections compete for one
-- shared database claim per cut side, including concurrent SQL writers.
CREATE TABLE fiber_planner_midspan_cut_pairs (
 id uuid PRIMARY KEY,
 company_id text NOT NULL,
 point_id uuid NOT NULL,
 a_cut uuid NOT NULL REFERENCES fiber_planner_midspan_cuts(id) ON DELETE RESTRICT,
 a_side text NOT NULL CHECK(a_side IN ('before','after')),
 b_cut uuid NOT NULL REFERENCES fiber_planner_midspan_cuts(id) ON DELETE RESTRICT,
 b_side text NOT NULL CHECK(b_side IN ('before','after')),
 CHECK(a_cut<>b_cut),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX fiber_midspan_cut_pair_point ON fiber_planner_midspan_cut_pairs(company_id,point_id);
CREATE TABLE fiber_planner_cut_side_claims (
 cut_id uuid NOT NULL REFERENCES fiber_planner_midspan_cuts(id) ON DELETE RESTRICT,
 side text NOT NULL CHECK(side IN ('before','after')),
 end_splice_id uuid REFERENCES fiber_planner_midspan_splices(id) ON DELETE CASCADE,
 pair_id uuid REFERENCES fiber_planner_midspan_cut_pairs(id) ON DELETE CASCADE,
 CHECK((end_splice_id IS NULL) <> (pair_id IS NULL)),
 PRIMARY KEY(cut_id,side)
);
INSERT INTO fiber_planner_cut_side_claims(cut_id,side,end_splice_id)
 SELECT cut_id,cut_side,id FROM fiber_planner_midspan_splices;
CREATE FUNCTION fiber_planner_cut_side_end_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO fiber_planner_cut_side_claims(cut_id,side,end_splice_id) VALUES(NEW.cut_id,NEW.cut_side,NEW.id);
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_cut_side_end_claim AFTER INSERT ON fiber_planner_midspan_splices
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_cut_side_end_claim();
CREATE FUNCTION fiber_planner_cut_pair_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  RAISE EXCEPTION 'Intermediate cut pair identity is immutable' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM fiber_planner_midspan_cuts a JOIN fiber_planner_midspan_cuts b
    ON a.company_id=b.company_id AND a.point_id=b.point_id AND a.cable_id<>b.cable_id
    WHERE a.id=NEW.a_cut AND b.id=NEW.b_cut AND a.company_id=NEW.company_id AND a.point_id=NEW.point_id) THEN
  RAISE EXCEPTION 'Invalid intermediate cut pair scope or cable' USING ERRCODE='23514';
 END IF;
 -- Stable order avoids cross-writer deadlocks when endpoints are reversed.
 INSERT INTO fiber_planner_cut_side_claims(cut_id,side,pair_id)
 SELECT cut_id,side,NEW.id FROM (VALUES(NEW.a_cut,NEW.a_side),(NEW.b_cut,NEW.b_side)) AS v(cut_id,side) ORDER BY cut_id,side;
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_cut_pair_claim AFTER INSERT OR UPDATE ON fiber_planner_midspan_cut_pairs
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_cut_pair_claim();
