-- A list, a project and the coming deadlines can be shown too (services/liveShows.js). The table only holds things minutes old, so it is
-- made again rather than copied.
DROP TABLE live_shows;
CREATE TABLE live_shows (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    key_name        TEXT NOT NULL UNIQUE,
    kind            TEXT NOT NULL CHECK (kind IN ('picture', 'outfit', 'trip', 'flight', 'list', 'project', 'deadlines')),
    file            TEXT,                          -- picture, outfit: <16 hex>.webp in the shows folder
    ref             INTEGER,                       -- trip, flight, project: the record; deadlines: how many days ahead
    caption         TEXT CHECK (caption IS NULL OR length(caption) <= 120),
    title           TEXT,                          -- outfit, list: its name
    items           TEXT,                          -- JSON: an outfit's pieces (names), a list's lines ({text, done?})
    personal        INTEGER NOT NULL CHECK (personal IN (0, 1)),
    minutes         INTEGER NOT NULL,
    screen_id       INTEGER REFERENCES live_screens(id) ON DELETE CASCADE,
    created_at      TEXT NOT NULL,
    seen_at         TEXT
);
