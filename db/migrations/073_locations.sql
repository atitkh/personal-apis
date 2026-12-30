-- Where Atit was. Sources (his phone, Home Assistant) send points; visits and trips are worked out from them. Points are kept for good, some
-- hundred thousand a year, so their rows are small. Admin only: never over MCP, and no coordinates or Wi-Fi names in logs or the activity log.
-- Times are UTC, in milliseconds since 1970, in the three location tables (services/locations.js).

-- One write-only token per source (services/locationKeys.js). Like signal_keys they are not rows of api_keys: they open the two POST routes of
-- routes/hub/locations.js and nothing else.
CREATE TABLE location_source_keys (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    source       TEXT NOT NULL,                      -- "overland", "home-assistant": the source of its points
    key_hash     TEXT NOT NULL UNIQUE,               -- SHA-256 of the token
    key_prefix   TEXT NOT NULL,
    paused       INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)), -- 1 = what it sends is accepted and dropped
    created_at   TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at   TEXT
);
CREATE UNIQUE INDEX idx_location_source_keys_active ON location_source_keys (source) WHERE revoked_at IS NULL;

CREATE TABLE location_points (
    source     TEXT NOT NULL,
    at         INTEGER NOT NULL,
    lat        REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lon        REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
    accuracy   INTEGER,                              -- metres
    altitude   REAL,                                 -- metres
    speed      REAL,                                 -- metres per second
    course     INTEGER,                              -- degrees, 0 to 359
    motion     TEXT,                                 -- "driving", or several: "driving,stationary"
    wifi       TEXT,                                 -- network name
    bssid      TEXT,                                 -- its access point
    pressure   REAL,                                 -- kPa
    battery    INTEGER,                              -- percent
    trip_mode  TEXT,                                 -- the mode of a trip started by hand on the phone: "train"
    visit      INTEGER NOT NULL DEFAULT 0 CHECK (visit IN (0, 1)), -- 1 = the source reports an arrival or a leaving, not just a position
    arrived_at INTEGER,                              -- only on a visit report: when he arrived and left, as the source says
    left_at    INTEGER,
    PRIMARY KEY (source, at)
) WITHOUT ROWID;
CREATE INDEX idx_location_points_at ON location_points (at);

-- A stay. Worked out from the points and may be worked out again, except where edited = 1.
CREATE TABLE location_visits (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    start_at     INTEGER NOT NULL,
    end_at       INTEGER,                            -- NULL = still there
    place_id     INTEGER REFERENCES places (id) ON DELETE SET NULL,
    airport_iata TEXT REFERENCES airports (iata) ON DELETE SET NULL, -- no place and no airport = an unnamed stay
    lat          REAL,                               -- the centre
    lon          REAL,
    spread       INTEGER,                            -- metres around the centre
    points       INTEGER NOT NULL DEFAULT 0,
    how          TEXT,                               -- how we know, a short word of the rule that made it
    confidence   REAL CHECK (confidence BETWEEN 0 AND 1),
    edited       INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)), -- 1 = changed by hand, never overwritten
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    CHECK (end_at IS NULL OR end_at >= start_at)
);
CREATE INDEX idx_location_visits_start ON location_visits (start_at);

-- The way between two stays. How long it took is end_at - start_at.
CREATE TABLE location_trips (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    from_visit_id INTEGER REFERENCES location_visits (id) ON DELETE SET NULL,
    to_visit_id   INTEGER REFERENCES location_visits (id) ON DELETE SET NULL,
    start_at      INTEGER NOT NULL,
    end_at        INTEGER,                           -- NULL = on the way
    distance      INTEGER,                           -- metres
    top_speed     REAL,                              -- metres per second
    mode          TEXT NOT NULL DEFAULT 'unknown' CHECK (mode IN ('walk', 'run', 'bike', 'drive', 'train', 'bus', 'flight', 'unknown')),
    mode_by       TEXT CHECK (mode_by IN ('phone', 'flight', 'atit')), -- who said so
    ask           INTEGER NOT NULL DEFAULT 0 CHECK (ask IN (0, 1)),    -- 1 = ask Atit how he went
    flight_id     INTEGER REFERENCES flights (id) ON DELETE SET NULL,
    edited        INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)), -- 1 = changed by hand, never overwritten
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    CHECK (end_at IS NULL OR end_at >= start_at)
);
CREATE INDEX idx_location_trips_start ON location_trips (start_at);
CREATE INDEX idx_location_trips_from ON location_trips (from_visit_id);
CREATE INDEX idx_location_trips_to ON location_trips (to_visit_id);
