-- Explicit cross-company boundary at two independently registered panel sockets.
-- Neither organization inherits the other's access. Grants start disabled.
CREATE TABLE fiber_planner_handoffs (
 id uuid PRIMARY KEY,
 code text NOT NULL UNIQUE CHECK(code ~ '^H-[0-9]{1,6}/P[0-9]{1,6}$'),
 a_company text NOT NULL, a_panel uuid NOT NULL, a_port integer NOT NULL CHECK(a_port>0),
 a_face text NOT NULL CHECK(a_face IN ('front','rear')),
 b_company text NOT NULL, b_panel uuid NOT NULL, b_port integer NOT NULL CHECK(b_port>0),
 b_face text NOT NULL CHECK(b_face IN ('front','rear')),
 allow_a boolean NOT NULL DEFAULT false, allow_b boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 CHECK(a_company<>b_company),
 FOREIGN KEY(a_panel,a_company) REFERENCES fiber_planner_panels(id,company_id) ON DELETE RESTRICT,
 FOREIGN KEY(b_panel,b_company) REFERENCES fiber_planner_panels(id,company_id) ON DELETE RESTRICT
);
CREATE INDEX fiber_handoff_company_a ON fiber_planner_handoffs(a_company);
CREATE INDEX fiber_handoff_company_b ON fiber_planner_handoffs(b_company);
-- A common uniqueness arbiter prevents a handoff and a local attachment
-- claiming the same socket, including across simultaneous transactions.
CREATE TABLE fiber_planner_handoff_socket_claims (
 panel_id uuid NOT NULL, port integer NOT NULL CHECK(port>0), face text NOT NULL CHECK(face IN ('front','rear')),
 local_link uuid, handoff_id uuid REFERENCES fiber_planner_handoffs(id) ON DELETE CASCADE,
 CHECK((local_link IS NULL) <> (handoff_id IS NULL)),
 PRIMARY KEY(panel_id,port,face)
);
INSERT INTO fiber_planner_handoff_socket_claims(panel_id,port,face,local_link)
 SELECT panel_id,port,face,link_id FROM fiber_planner_panel_sockets;
CREATE FUNCTION fiber_planner_handoff_local_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN
  DELETE FROM fiber_planner_handoff_socket_claims WHERE panel_id=OLD.panel_id AND port=OLD.port
   AND face=OLD.face AND local_link=OLD.link_id;
 END IF;
 IF TG_OP IN ('INSERT','UPDATE') THEN
  INSERT INTO fiber_planner_handoff_socket_claims(panel_id,port,face,local_link)
   VALUES(NEW.panel_id,NEW.port,NEW.face,NEW.link_id);
 END IF;
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_handoff_local_claim AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_panel_sockets
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_handoff_local_claim();
CREATE FUNCTION fiber_planner_handoff_boundary_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO fiber_planner_handoff_socket_claims(panel_id,port,face,handoff_id)
 VALUES(NEW.a_panel,NEW.a_port,NEW.a_face,NEW.id),(NEW.b_panel,NEW.b_port,NEW.b_face,NEW.id);
 RETURN NULL;
END;
$$;
CREATE TRIGGER fiber_handoff_boundary_claim AFTER INSERT ON fiber_planner_handoffs
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_handoff_boundary_claim();
