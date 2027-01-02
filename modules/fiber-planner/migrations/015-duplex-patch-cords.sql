-- A duplex cord is one physical identity with two explicitly mapped lanes.
-- Existing simplex records, socket claims and previous migrations are unchanged.
-- Lane attachments remain ordinary patch-cord links, readable by the previous
-- module during rollback; grouping is additive and carries no optical polarity.
CREATE TABLE fiber_planner_duplex_cords (
 id uuid PRIMARY KEY, company_id text NOT NULL,
 point_id uuid NOT NULL, code text NOT NULL CHECK(char_length(code) BETWEEN 1 AND 62),
 UNIQUE(id,company_id), UNIQUE(company_id,code),
 FOREIGN KEY(point_id,company_id) REFERENCES fiber_planner_points(id,company_id) ON DELETE CASCADE
);
CREATE TABLE fiber_planner_duplex_lanes (
 duplex_id uuid NOT NULL, company_id text NOT NULL,
 lane_a text NOT NULL CHECK(lane_a IN ('A','B')),
 lane_b text NOT NULL CHECK(lane_b IN ('A','B')),
 link_id uuid NOT NULL UNIQUE,
 PRIMARY KEY(duplex_id,lane_a), UNIQUE(duplex_id,lane_b),
 FOREIGN KEY(duplex_id,company_id) REFERENCES fiber_planner_duplex_cords(id,company_id) ON DELETE CASCADE,
 FOREIGN KEY(link_id,company_id) REFERENCES fiber_planner_optical_links(id,company_id) ON DELETE CASCADE
);
CREATE FUNCTION fiber_planner_cleanup_duplex_cord() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM fiber_planner_duplex_cords d WHERE d.id=OLD.duplex_id
  AND NOT EXISTS(SELECT 1 FROM fiber_planner_duplex_lanes l WHERE l.duplex_id=d.id);
 RETURN OLD;
END;
$$;
CREATE TRIGGER fiber_duplex_cleanup AFTER DELETE ON fiber_planner_duplex_lanes
 FOR EACH ROW EXECUTE FUNCTION fiber_planner_cleanup_duplex_cord();
