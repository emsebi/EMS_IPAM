-- Physical placement is independent of optical connectivity. Both saved
-- midspan fusion kinds and legacy whole-end splices share one numbered slot.
CREATE TABLE fiber_planner_midspan_splice_positions (
 link_id uuid PRIMARY KEY, company_id text NOT NULL, point_id uuid NOT NULL,
 end_splice_id uuid REFERENCES fiber_planner_midspan_splices(id) ON DELETE CASCADE,
 pair_id uuid REFERENCES fiber_planner_midspan_cut_pairs(id) ON DELETE CASCADE,
 cassette_id uuid, position integer CHECK(position BETWEEN 1 AND 288),
 revision integer NOT NULL CHECK(revision>0),
 CHECK((end_splice_id IS NULL) <> (pair_id IS NULL)),
 CHECK(link_id=COALESCE(end_splice_id,pair_id)),
 CHECK((cassette_id IS NULL) = (position IS NULL)),
 FOREIGN KEY(cassette_id,company_id,point_id) REFERENCES fiber_planner_cassettes(id,company_id,point_id) ON DELETE RESTRICT
);
CREATE TABLE fiber_planner_cassette_slot_claims (
 cassette_id uuid NOT NULL, position integer NOT NULL CHECK(position BETWEEN 1 AND 288),
 legacy_link_id uuid UNIQUE REFERENCES fiber_planner_splice_positions(link_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
 midspan_link_id uuid UNIQUE REFERENCES fiber_planner_midspan_splice_positions(link_id) ON DELETE CASCADE,
 CHECK((legacy_link_id IS NULL) <> (midspan_link_id IS NULL)),
 PRIMARY KEY(cassette_id,position)
);
INSERT INTO fiber_planner_cassette_slot_claims(cassette_id,position,legacy_link_id)
 SELECT cassette_id,position,link_id FROM fiber_planner_splice_positions WHERE cassette_id IS NOT NULL;
CREATE FUNCTION fiber_planner_check_midspan_position() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.link_id,OLD.company_id,OLD.point_id,OLD.end_splice_id,OLD.pair_id)
   IS DISTINCT FROM (NEW.link_id,NEW.company_id,NEW.point_id,NEW.end_splice_id,NEW.pair_id) THEN
  RAISE EXCEPTION 'Midspan placement identity is immutable' USING ERRCODE='23514';
 END IF;
 IF NOT (EXISTS(SELECT 1 FROM fiber_planner_midspan_splices WHERE id=NEW.end_splice_id AND company_id=NEW.company_id AND point_id=NEW.point_id)
   OR EXISTS(SELECT 1 FROM fiber_planner_midspan_cut_pairs WHERE id=NEW.pair_id AND company_id=NEW.company_id AND point_id=NEW.point_id)) THEN
  RAISE EXCEPTION 'A cassette position requires a midspan fusion at the same point' USING ERRCODE='23514';
 END IF;
 IF NEW.cassette_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM fiber_planner_cassettes WHERE id=NEW.cassette_id AND company_id=NEW.company_id AND point_id=NEW.point_id AND capacity>=NEW.position) THEN
  RAISE EXCEPTION 'Cassette position outside capacity or scope' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fiber_midspan_position_guard BEFORE INSERT OR UPDATE ON fiber_planner_midspan_splice_positions
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_check_midspan_position();
CREATE FUNCTION fiber_planner_legacy_slot_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN
  DELETE FROM fiber_planner_cassette_slot_claims WHERE legacy_link_id=OLD.link_id;
 END IF;
 IF TG_OP IN ('INSERT','UPDATE') THEN
  IF NEW.cassette_id IS NOT NULL THEN
   INSERT INTO fiber_planner_cassette_slot_claims(cassette_id,position,legacy_link_id) VALUES(NEW.cassette_id,NEW.position,NEW.link_id);
  END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER fiber_legacy_slot_claim AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_splice_positions
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_legacy_slot_claim();
CREATE FUNCTION fiber_planner_midspan_slot_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN
  DELETE FROM fiber_planner_cassette_slot_claims WHERE midspan_link_id=OLD.link_id;
 END IF;
 IF TG_OP IN ('INSERT','UPDATE') THEN
  IF NEW.cassette_id IS NOT NULL THEN
   INSERT INTO fiber_planner_cassette_slot_claims(cassette_id,position,midspan_link_id) VALUES(NEW.cassette_id,NEW.position,NEW.link_id);
  END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER fiber_midspan_slot_claim AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_midspan_splice_positions
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_midspan_slot_claim();
