-- Things agents show on the live screens (services/liveShows.js). Off for every agent until the admin turns it on.
ALTER TABLE live_agents ADD COLUMN may_show INTEGER NOT NULL DEFAULT 0 CHECK (may_show IN (0, 1));
CREATE TABLE live_shows (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    key_name        TEXT NOT NULL UNIQUE,          -- one per agent: a new one replaces the old
    kind            TEXT NOT NULL CHECK (kind IN ('picture', 'outfit')),
    file            TEXT NOT NULL,                 -- <16 hex>.webp in the shows folder next to the database
    caption         TEXT CHECK (caption IS NULL OR length(caption) <= 120),
    title           TEXT,                          -- an outfit's name
    items           TEXT,                          -- an outfit's pieces, a JSON list of names
    personal        INTEGER NOT NULL CHECK (personal IN (0, 1)),
    minutes         INTEGER NOT NULL,
    screen_id       INTEGER REFERENCES live_screens(id) ON DELETE CASCADE, -- NULL: every screen
    created_at      TEXT NOT NULL,
    seen_at         TEXT                           -- first put on a visible screen; the minutes count from here
);
