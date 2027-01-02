-- Explicit single-strand patch cords use the same atomic socket reservations
-- as cable terminations. Existing endpoint/face records are not rewritten.
ALTER TABLE fiber_planner_optical_links DROP CONSTRAINT fiber_planner_optical_links_kind_check;
ALTER TABLE fiber_planner_optical_links ADD CONSTRAINT fiber_planner_optical_links_kind_check
 CHECK(kind IN ('splice','termination','patch-cord'));
CREATE TABLE fiber_planner_patch_cords (
 link_id uuid PRIMARY KEY, company_id text NOT NULL,
 code text NOT NULL CHECK(char_length(code) BETWEEN 1 AND 64),
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
 fiber_type text NOT NULL CHECK(fiber_type IN ('SM','MM')),
 length_m numeric(8,2) CHECK(length_m>0 AND length_m<=100000),
 connector_a text NOT NULL CHECK(connector_a IN ('SC/UPC','SC/APC','LC/UPC','LC/APC','FC/UPC','FC/APC','ST/UPC')),
 connector_b text NOT NULL CHECK(connector_b IN ('SC/UPC','SC/APC','LC/UPC','LC/APC','FC/UPC','FC/APC','ST/UPC')),
 face_a text NOT NULL CHECK(face_a IN ('front','rear')),
 face_b text NOT NULL CHECK(face_b IN ('front','rear')),
 FOREIGN KEY(link_id,company_id) REFERENCES fiber_planner_optical_links(id,company_id) ON DELETE CASCADE,
 UNIQUE(company_id,code)
);
CREATE OR REPLACE FUNCTION fiber_planner_refresh_panel_sockets(target_link uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM fiber_planner_panel_sockets WHERE link_id=target_link;
 INSERT INTO fiber_planner_panel_sockets(panel_id,port,face,link_id,side,company_id)
 SELECT e.panel_id,e.port,s.face,e.link_id,e.side,e.company_id
 FROM fiber_planner_optical_ends e
 JOIN fiber_planner_optical_links l ON l.id=e.link_id AND l.company_id=e.company_id
 LEFT JOIN fiber_planner_termination_faces f ON f.link_id=e.link_id AND f.company_id=e.company_id
 LEFT JOIN fiber_planner_patch_cords c ON c.link_id=e.link_id AND c.company_id=e.company_id
 CROSS JOIN (VALUES('front'),('rear')) AS s(face)
 WHERE e.link_id=target_link AND e.panel_id IS NOT NULL
 AND s.face=ANY(CASE
  WHEN c.link_id IS NOT NULL THEN ARRAY[CASE WHEN e.side='a' THEN c.face_a ELSE c.face_b END]
  WHEN COALESCE(f.face,'unknown')='unknown' THEN ARRAY['front','rear']
  ELSE ARRAY[f.face] END);
END;
$$;
CREATE TRIGGER fiber_patch_cord_sockets AFTER INSERT OR UPDATE OR DELETE ON fiber_planner_patch_cords
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_sync_panel_sockets();
