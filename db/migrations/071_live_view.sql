-- The view a live screen shows (services/liveScreens.js VIEWS): tiles, the map, and transit once its own task lands. Existing screens stay on tiles.
ALTER TABLE live_screens ADD COLUMN view TEXT NOT NULL DEFAULT 'tiles' CHECK (view IN ('tiles', 'map', 'transit'));
