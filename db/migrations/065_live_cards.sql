-- Trips and flights can be shown too (services/liveShows.js). They keep the record's number and are drawn from it as it is now, so
-- a new gate or a delay reaches the screen. Shows last minutes, so the table is made again rather than copied.
DROP TABLE live_shows;
CREATE TABLE live_shows (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    key_name        TEXT NOT NULL UNIQUE,
    kind            TEXT NOT NULL CHECK (kind IN ('picture', 'outfit', 'trip', 'flight')),
    file            TEXT,                          -- picture, outfit: <16 hex>.webp in the shows folder
    ref             INTEGER,                       -- trip, flight: the record
    caption         TEXT CHECK (caption IS NULL OR length(caption) <= 120),
    title           TEXT,
    items           TEXT,
    personal        INTEGER NOT NULL CHECK (personal IN (0, 1)),
    minutes         INTEGER NOT NULL,
    screen_id       INTEGER REFERENCES live_screens(id) ON DELETE CASCADE,
    created_at      TEXT NOT NULL,
    seen_at         TEXT
);
