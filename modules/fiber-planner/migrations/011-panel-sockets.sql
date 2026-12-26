-- Each numbered strand position has separate front and rear sockets.
-- An unreviewed legacy face reserves both; no continuity is inferred.
ALTER TABLE fiber_planner_optical_ends
 ADD CONSTRAINT fiber_panel_end_identity UNIQUE(link_id,side,panel_id,port,company_id);
CREATE TABLE fiber_planner_panel_sockets (
 panel_id uuid NOT NULL, port integer NOT NULL CHECK(port>0),
 face text NOT NULL CHECK(face IN ('front','rear')),
 link_id uuid NOT NULL, side text NOT NULL, company_id text NOT NULL,
 PRIMARY KEY(panel_id,port,face),
 FOREIGN KEY(link_id,side,panel_id,port,company_id)
  REFERENCES fiber_planner_optical_ends(link_id,side,panel_id,port,company_id) ON DELETE CASCADE
);
CREATE INDEX fiber_panel_socket_link ON fiber_planner_panel_sockets(link_id);

CREATE FUNCTION fiber_planner_refresh_panel_sockets(target_link uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM fiber_planner_panel_sockets WHERE link_id=target_link;
 INSERT INTO fiber_planner_panel_sockets(panel_id,port,face,link_id,side,company_id)
 SELECT e.panel_id,e.port,s.face,e.link_id,e.side,e.company_id
 FROM fiber_planner_optical_ends e
 JOIN fiber_planner_optical_links l ON l.id=e.link_id AND l.company_id=e.company_id
 LEFT JOIN fiber_planner_termination_faces f ON f.link_id=e.link_id AND f.company_id=e.company_id
 CROSS JOIN (VALUES('front'),('rear')) AS s(face)
 WHERE e.link_id=target_link AND e.panel_id IS NOT NULL
 AND (COALESCE(f.face,'unknown')='unknown' OR f.face=s.face);
END;
$$;
CREATE FUNCTION fiber_planner_sync_panel_sockets() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  -- A cascading parent deletion must not recreate unknown reservations.
  PERFORM fiber_planner_refresh_panel_sockets(OLD.link_id);
 ELSE
  PERFORM fiber_planner_refresh_panel_sockets(NEW.link_id);
 END IF;
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_panel_end_sockets AFTER INSERT ON fiber_planner_optical_ends
 FOR EACH ROW WHEN (NEW.panel_id IS NOT NULL) EXECUTE FUNCTION fiber_planner_sync_panel_sockets();
CREATE TRIGGER fiber_panel_face_sockets AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_termination_faces
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_sync_panel_sockets();

-- Preserve every old endpoint, identity, face and revision; only add reservations.
INSERT INTO fiber_planner_panel_sockets(panel_id,port,face,link_id,side,company_id)
SELECT e.panel_id,e.port,s.face,e.link_id,e.side,e.company_id
FROM fiber_planner_optical_ends e
LEFT JOIN fiber_planner_termination_faces f ON f.link_id=e.link_id AND f.company_id=e.company_id
CROSS JOIN (VALUES('front'),('rear')) AS s(face)
WHERE e.panel_id IS NOT NULL AND (COALESCE(f.face,'unknown')='unknown' OR f.face=s.face);
ALTER TABLE fiber_planner_optical_ends DROP CONSTRAINT fiber_planner_optical_ends_panel_id_port_key;
