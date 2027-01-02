-- Existing optical profiles and cable IDs remain unchanged.
ALTER TABLE fiber_planner_cables DROP CONSTRAINT fiber_planner_cables_fiber_type_check;
ALTER TABLE fiber_planner_cables ADD CONSTRAINT fiber_planner_cables_fiber_type_check
 CHECK (fiber_type IN ('SM','MM','Cat5e','Cat6','Cat6A','Cat7','Cat8','Copper (other)'));
