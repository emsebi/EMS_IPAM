-- Internal front/rear continuity is recorded per numbered optical position.
-- No existing panel, connection, socket reservation or migration is rewritten.
-- Keeping disconnected rows preserves revision history across reconnects.
CREATE TABLE fiber_planner_adapter_continuity (
 panel_id uuid NOT NULL, company_id text NOT NULL,
 port integer NOT NULL CHECK(port BETWEEN 1 AND 576),
 connected boolean NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 PRIMARY KEY(panel_id,port),
 FOREIGN KEY(panel_id,company_id) REFERENCES fiber_planner_panels(id,company_id) ON DELETE RESTRICT
);
