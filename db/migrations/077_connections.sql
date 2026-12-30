-- Other apps the hub signs in to by itself to bring data in (services/connections). Not the connectors of migration 051: those offer an app's
-- tools to agents, and nothing here gives an agent anything. The token is an encrypted hub_settings row (secret.connection.<id>), never here.
CREATE TABLE connections (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    type              TEXT NOT NULL,                 -- a type of services/connections: "home-assistant"
    title             TEXT NOT NULL,
    address           TEXT NOT NULL,
    paused            INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    every_seconds     INTEGER CHECK (every_seconds IS NULL OR every_seconds >= 10), -- read this often; NULL = follows changes live
    status            TEXT NOT NULL DEFAULT 'new',   -- new, empty, connecting, connected, retrying, refused
    error             TEXT,                          -- one of our own sentences, never what the other side wrote
    read_until        INTEGER,                       -- UTC ms: everything up to here was handled. NULL = read all the app still keeps
    not_before        INTEGER,                       -- UTC ms: the end of the last pause; what happened before is not fetched afterwards
    last_connected_at TEXT,
    last_break_at     TEXT,                          -- when a working connection was last lost
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
);

-- What a connection brings in. Nothing is used without a row here that is on.
CREATE TABLE connection_feeds (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id INTEGER NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    item          TEXT NOT NULL,                     -- the app's own id of it, such as an entity of Home Assistant
    name          TEXT,                              -- as the app calls it, for the page
    device        TEXT,
    role          TEXT NOT NULL,                     -- what it is, open-ended: "phone.position", "steps", "heart_rate"
    domain        TEXT NOT NULL,                     -- where it goes: "locations", "health"
    enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    every_seconds INTEGER CHECK (every_seconds IS NULL OR every_seconds >= 10), -- NULL = as the connection
    last_value_at INTEGER,                           -- UTC ms, by the app's clock
    UNIQUE (connection_id, item, role)
);

-- How many values came in per day (hub time zone). The points and health values do not say which way they came.
CREATE TABLE connection_days (
    connection_id INTEGER NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    date          TEXT NOT NULL,
    count         INTEGER NOT NULL,
    PRIMARY KEY (connection_id, date)
) WITHOUT ROWID;
