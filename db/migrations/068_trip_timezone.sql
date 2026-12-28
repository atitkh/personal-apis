-- The zone of a trip without flights (a drive to another state). With flights, the landings decide (services/lib/tz.js).
ALTER TABLE trips ADD COLUMN timezone TEXT;
