-- Live screens (services/liveScreens.js): view-only links to a page that shows what the agents are doing. Only the token's hash is kept.
CREATE TABLE live_screens (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    token_hash      TEXT NOT NULL UNIQUE,
    show_titles     INTEGER NOT NULL DEFAULT 1,
    show_notes      INTEGER NOT NULL DEFAULT 1,
    show_personal   INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    expires_at      TEXT,
    last_seen_at    TEXT
);
-- What an agent is called on the screens, and its colour (an index), kept so that it does not change.
CREATE TABLE live_agents (
    key_name    TEXT PRIMARY KEY,
    label       TEXT,
    colour      INTEGER NOT NULL
);
