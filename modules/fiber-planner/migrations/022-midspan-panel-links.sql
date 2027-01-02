-- An explicitly recorded intermediate cut can terminate on one physical
-- panel socket. Retain the pre-existing claim ledger; mirror it into a
-- common arbiter so all three kinds of cut attachment are mutually exclusive.
CREATE TABLE fiber_planner_midspan_panel_links (
 id uuid PRIMARY KEY,
 company_id text NOT NULL,
 point_id uuid NOT NULL,
 cut_id uuid NOT NULL REFERENCES fiber_planner_midspan_cuts(id) ON DELETE RESTRICT,
 cut_side text NOT NULL CHECK(cut_side IN ('before','after')),
 panel_id uuid NOT NULL,
 port integer NOT NULL CHECK(port>0),
 face text NOT NULL CHECK(face IN ('front','rear')),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(panel_id,company_id) REFERENCES fiber_planner_panels(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX fiber_midspan_panel_link_point ON fiber_planner_midspan_panel_links(company_id,point_id);
CREATE TABLE fiber_planner_cut_attachment_claims (
 cut_id uuid NOT NULL REFERENCES fiber_planner_midspan_cuts(id) ON DELETE RESTRICT,
 side text NOT NULL CHECK(side IN ('before','after')),
 legacy_cut_id uuid,
 legacy_side text,
 panel_link_id uuid REFERENCES fiber_planner_midspan_panel_links(id) ON DELETE CASCADE,
 CHECK((legacy_cut_id IS NULL AND legacy_side IS NULL AND panel_link_id IS NOT NULL)
    OR (legacy_cut_id IS NOT NULL AND legacy_side IS NOT NULL AND panel_link_id IS NULL AND legacy_cut_id=cut_id AND legacy_side=side)),
 FOREIGN KEY(legacy_cut_id,legacy_side) REFERENCES fiber_planner_cut_side_claims(cut_id,side) ON DELETE CASCADE,
 PRIMARY KEY(cut_id,side)
);
INSERT INTO fiber_planner_cut_attachment_claims(cut_id,side,legacy_cut_id,legacy_side)
 SELECT cut_id,side,cut_id,side FROM fiber_planner_cut_side_claims;
CREATE FUNCTION fiber_planner_cut_attachment_legacy_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  RAISE EXCEPTION 'Cut side claim is immutable' USING ERRCODE='23514';
 END IF;
 INSERT INTO fiber_planner_cut_attachment_claims(cut_id,side,legacy_cut_id,legacy_side)
 VALUES(NEW.cut_id,NEW.side,NEW.cut_id,NEW.side);
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_cut_attachment_legacy_claim AFTER INSERT OR UPDATE ON fiber_planner_cut_side_claims
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_cut_attachment_legacy_claim();
CREATE FUNCTION fiber_planner_midspan_panel_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  RAISE EXCEPTION 'Intermediate panel termination identity is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN
  DELETE FROM fiber_planner_handoff_socket_claims WHERE panel_id=OLD.panel_id AND port=OLD.port
   AND face=OLD.face AND local_link=OLD.id;
  RETURN NULL;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM fiber_planner_midspan_cuts c JOIN fiber_planner_panels p
     ON p.company_id=c.company_id AND p.point_id=c.point_id
     WHERE c.id=NEW.cut_id AND p.id=NEW.panel_id AND c.company_id=NEW.company_id
      AND c.point_id=NEW.point_id AND NEW.port<=p.adapters*CASE WHEN p.duplex THEN 2 ELSE 1 END) THEN
  RAISE EXCEPTION 'Invalid intermediate panel termination scope or socket' USING ERRCODE='23514';
 END IF;
 INSERT INTO fiber_planner_cut_attachment_claims(cut_id,side,panel_link_id) VALUES(NEW.cut_id,NEW.cut_side,NEW.id);
 INSERT INTO fiber_planner_handoff_socket_claims(panel_id,port,face,local_link)
 VALUES(NEW.panel_id,NEW.port,NEW.face,NEW.id);
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_midspan_panel_claim AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_midspan_panel_links
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_midspan_panel_claim();
