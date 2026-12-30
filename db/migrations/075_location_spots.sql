-- A spot for each saved place (services/locationSpots.js). place_hint: the places.id that the address sent with a point matched (the address
-- itself is never stored); 0: Atit said it is not there, so it is not learned again. No foreign key: a hint of a deleted place counts for nothing.
ALTER TABLE location_points ADD COLUMN place_hint INTEGER;
CREATE INDEX idx_location_points_hint ON location_points (place_hint) WHERE place_hint IS NOT NULL;
-- Spots that are not a place: no new one is suggested inside these circles.
CREATE TABLE location_spots_dismissed (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    lat        REAL NOT NULL,
    lon        REAL NOT NULL,
    radius_m   INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
