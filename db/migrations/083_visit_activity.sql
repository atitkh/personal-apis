-- What he did at a place when he kept moving around in it (laps around a lake, a walk through a market): one visit, not trips.
ALTER TABLE location_visits ADD COLUMN activity TEXT CHECK (activity IN ('walk', 'run', 'bike'));
ALTER TABLE location_visits ADD COLUMN distance INTEGER; -- metres he went there, only with an activity
