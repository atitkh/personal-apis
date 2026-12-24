-- Files of the public portfolio kept by the hub (pictures, animations, 3D files), with where each came from, so a
-- switched link can be switched back. site = 1: the website itself uses it (the 3D gallery), no project points at it.
CREATE TABLE portfolio_media (
    source_url TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    source_bytes INTEGER NOT NULL,
    site INTEGER NOT NULL DEFAULT 0 CHECK (site IN (0, 1)),
    created_at TEXT NOT NULL
);
CREATE INDEX portfolio_media_name ON portfolio_media (name);
