-- The changes of the zone he is in, as they were found (services/timeZone.js): a row holds from from_at until the next one, so a past day keeps
-- its zone. Before the first row the zone is worked out from the trips (services/lib/tz.js). from_at in UTC milliseconds.
CREATE TABLE time_zones (
    from_at INTEGER PRIMARY KEY,
    tz      TEXT NOT NULL,
    why     TEXT NOT NULL CHECK (why IN ('location', 'trip', 'home')),
    trip_id INTEGER REFERENCES trips (id) ON DELETE SET NULL
);
