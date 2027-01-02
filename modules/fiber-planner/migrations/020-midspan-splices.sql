-- A selected side of an explicitly open intermediate core can be fused to
-- one real, independently recorded cable end at the same physical point.
CREATE TABLE fiber_planner_midspan_splices (
 id uuid PRIMARY KEY,
 company_id text NOT NULL,
 point_id uuid NOT NULL,
 cut_id uuid NOT NULL REFERENCES fiber_planner_midspan_cuts(id) ON DELETE RESTRICT,
 cut_side text NOT NULL CHECK(cut_side IN ('before','after')),
 cable_id uuid NOT NULL,
 end_side text NOT NULL CHECK(end_side IN ('start','end')),
 route_id uuid NOT NULL,
 route_revision integer NOT NULL CHECK(route_revision>0),
 step_id uuid NOT NULL,
 core integer NOT NULL CHECK(core>0),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(step_id) REFERENCES fiber_planner_route_steps(id) ON DELETE RESTRICT,
 UNIQUE(cut_id,cut_side)
);
CREATE INDEX fiber_midspan_splice_point ON fiber_planner_midspan_splices(company_id,point_id);
-- Shared database arbiter, including concurrent ordinary splice/termination
-- writes and edits. The existing optical tables and their ledger stay intact.
CREATE TABLE fiber_planner_core_end_claims (
 cable_id uuid NOT NULL, end_side text NOT NULL CHECK(end_side IN ('start','end')), core integer NOT NULL CHECK(core>0),
 local_link uuid, midspan_id uuid REFERENCES fiber_planner_midspan_splices(id) ON DELETE CASCADE,
 CHECK((local_link IS NULL) <> (midspan_id IS NULL)),
 PRIMARY KEY(cable_id,end_side,core)
);
INSERT INTO fiber_planner_core_end_claims(cable_id,end_side,core,local_link)
 SELECT cable_id,end_side,core,link_id FROM fiber_planner_optical_ends WHERE cable_id IS NOT NULL;
CREATE FUNCTION fiber_planner_core_local_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN
  IF OLD.cable_id IS NOT NULL THEN
   DELETE FROM fiber_planner_core_end_claims WHERE cable_id=OLD.cable_id AND end_side=OLD.end_side AND core=OLD.core AND local_link=OLD.link_id;
  END IF;
 END IF;
 IF TG_OP IN ('INSERT','UPDATE') THEN
  IF NEW.cable_id IS NOT NULL THEN
   INSERT INTO fiber_planner_core_end_claims(cable_id,end_side,core,local_link) VALUES(NEW.cable_id,NEW.end_side,NEW.core,NEW.link_id);
  END IF;
 END IF;
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_core_local_claim AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_optical_ends
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_core_local_claim();

-- The new attachment participates even if inserted outside the HTTP handler.
-- Enforce exact scope of the cut and prevent fusing its two sides together.
CREATE FUNCTION fiber_planner_midspan_end_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  RAISE EXCEPTION 'Intermediate splice identity is immutable' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM fiber_planner_midspan_cuts c
    WHERE c.id=NEW.cut_id AND c.company_id=NEW.company_id AND c.point_id=NEW.point_id AND c.cable_id<>NEW.cable_id) THEN
  RAISE EXCEPTION 'Invalid intermediate splice scope or cable' USING ERRCODE='23514';
 END IF;
 INSERT INTO fiber_planner_core_end_claims(cable_id,end_side,core,midspan_id)
 VALUES(NEW.cable_id,NEW.end_side,NEW.core,NEW.id);
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_midspan_end_claim AFTER INSERT OR UPDATE ON fiber_planner_midspan_splices
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_midspan_end_claim();
