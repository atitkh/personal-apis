-- The places of the live map (services/livePlaces.js), kept so that nothing on it ever moves. Coordinates in map units.
-- cap: how many slots the inner part of the circle is divided into; it doubles when the area is full, x, y and r never change.
CREATE TABLE live_map_areas (
    key TEXT PRIMARY KEY,
    x REAL NOT NULL,
    y REAL NOT NULL,
    r REAL NOT NULL,
    cap INTEGER NOT NULL CHECK (cap > 0)
) WITHOUT ROWID;
-- used_at is only read for the ring of a project (area <key>#ring), where the one unused longest gives its place away.
CREATE TABLE live_map_slots (
    area TEXT NOT NULL,
    key TEXT NOT NULL,
    slot INTEGER NOT NULL CHECK (slot >= 0),
    used_at TEXT,
    PRIMARY KEY (area, key),
    UNIQUE (area, slot)
) WITHOUT ROWID;
