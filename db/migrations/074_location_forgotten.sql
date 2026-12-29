-- Time ranges Atit had the hub forget (services/locations.js forgetRange). Points of such a time are refused when a source sends them again,
-- and no stay or trip is worked out across it: the hub must not guess what it was told to forget. UTC milliseconds, both ends included.
CREATE TABLE location_forgotten (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    from_at INTEGER NOT NULL,
    to_at   INTEGER NOT NULL,
    CHECK (to_at >= from_at)
);
CREATE INDEX idx_location_forgotten_to ON location_forgotten (to_at);
