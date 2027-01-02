-- An explicitly recorded passive splitter, not a panel or a cable splice.
CREATE TABLE fiber_planner_splitters (
 id uuid PRIMARY KEY, company_id text NOT NULL, point_id uuid NOT NULL,
 code text NOT NULL, name text NOT NULL, outputs integer NOT NULL CHECK(outputs IN (2,4,8,16,32)),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 UNIQUE(id,company_id,point_id), UNIQUE(company_id,code)
);
CREATE TABLE fiber_planner_splitter_attachments (
 id uuid PRIMARY KEY, company_id text NOT NULL, point_id uuid NOT NULL, splitter_id uuid NOT NULL,
 port integer NOT NULL CHECK(port BETWEEN 0 AND 32),
 cable_id uuid NOT NULL, end_side text NOT NULL CHECK(end_side IN ('start','end')),
 route_id uuid NOT NULL, route_revision integer NOT NULL CHECK(route_revision>0), step_id uuid NOT NULL,
 core integer NOT NULL CHECK(core>0),
 FOREIGN KEY(splitter_id,company_id,point_id) REFERENCES fiber_planner_splitters(id,company_id,point_id) ON DELETE RESTRICT,
 FOREIGN KEY(cable_id,company_id) REFERENCES fiber_planner_cables(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(route_id,company_id) REFERENCES fiber_planner_routes(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(step_id) REFERENCES fiber_planner_route_steps(id) ON DELETE RESTRICT,
 UNIQUE(splitter_id,port)
);
-- One unique arbiter shared with every ordinary/midspan whole-end attachment,
-- including writes from the previous module version.
CREATE TABLE fiber_planner_all_core_end_claims (
 cable_id uuid NOT NULL, end_side text NOT NULL, core integer NOT NULL,
 legacy boolean NOT NULL, splitter_attachment_id uuid UNIQUE REFERENCES fiber_planner_splitter_attachments(id) ON DELETE CASCADE,
 CHECK(legacy = (splitter_attachment_id IS NULL)), PRIMARY KEY(cable_id,end_side,core)
);
INSERT INTO fiber_planner_all_core_end_claims(cable_id,end_side,core,legacy)
 SELECT cable_id,end_side,core,true FROM fiber_planner_core_end_claims;
CREATE FUNCTION fiber_planner_legacy_end_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN
  DELETE FROM fiber_planner_all_core_end_claims WHERE cable_id=OLD.cable_id AND end_side=OLD.end_side AND core=OLD.core AND legacy;
 END IF;
 IF TG_OP IN ('UPDATE','INSERT') THEN
  INSERT INTO fiber_planner_all_core_end_claims(cable_id,end_side,core,legacy) VALUES(NEW.cable_id,NEW.end_side,NEW.core,true);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER fiber_legacy_end_claim AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_core_end_claims
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_legacy_end_claim();
CREATE FUNCTION fiber_planner_splitter_end_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Splitter attachment identity is immutable' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM fiber_planner_splitters x
  JOIN fiber_planner_cables f ON f.id=NEW.cable_id AND f.company_id=x.company_id
  JOIN fiber_planner_route_cables l ON l.cable_id=f.id AND l.company_id=f.company_id AND l.route_id=NEW.route_id
  JOIN fiber_planner_routes r ON r.id=l.route_id AND r.company_id=l.company_id
  JOIN fiber_planner_route_steps s ON s.id=NEW.step_id AND s.route_id=r.id AND s.company_id=r.company_id
  WHERE x.id=NEW.splitter_id AND x.company_id=NEW.company_id AND x.point_id=NEW.point_id
   AND s.point_id=x.point_id AND r.revision=NEW.route_revision AND NEW.port<=x.outputs
   AND f.fiber_type IN ('SM','MM') AND NEW.core<=(f.profile->>'total')::integer
   AND ((NEW.end_side='start' AND s.position=0) OR (NEW.end_side='end' AND s.position=(SELECT max(t.position) FROM fiber_planner_route_steps t WHERE t.route_id=r.id)))
   AND (SELECT count(*) FROM fiber_planner_route_cables a WHERE a.cable_id=f.id)=1
   AND NOT EXISTS(SELECT 1 FROM fiber_planner_route_cable_sections a WHERE a.cable_id=f.id)) THEN
  RAISE EXCEPTION 'Invalid splitter port or cable endpoint' USING ERRCODE='23514';
 END IF;
 INSERT INTO fiber_planner_all_core_end_claims(cable_id,end_side,core,legacy,splitter_attachment_id)
 VALUES(NEW.cable_id,NEW.end_side,NEW.core,false,NEW.id);
 RETURN NULL;
END $$;
CREATE TRIGGER fiber_splitter_end_claim AFTER INSERT OR UPDATE ON fiber_planner_splitter_attachments
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_splitter_end_claim();
