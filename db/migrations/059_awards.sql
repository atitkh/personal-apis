-- Awards (services/awards.js): part of the portfolio domain. One row per award; link_kind and link_id point at the project, paper or portfolio
-- entry it was won with (no foreign key: a deleted record simply leaves the award without a link). file is the name of a stored portfolio
-- file (portfolio_media.name): a photo or a certificate.
CREATE TABLE awards (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    published   INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
    title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    year        INTEGER NOT NULL CHECK (year BETWEEN 1950 AND 2200),
    issuer      TEXT,
    kind        TEXT NOT NULL CHECK (kind IN ('hackathon', 'academic', 'other')),
    place       INTEGER CHECK (place IS NULL OR place BETWEEN 1 AND 3),
    description TEXT,
    link_kind   TEXT CHECK (link_kind IS NULL OR link_kind IN ('project', 'paper', 'entry')),
    link_id     INTEGER,
    file        TEXT,
    current_rev INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    updated_by  TEXT NOT NULL
);
CREATE TABLE award_revisions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    award_id    INTEGER NOT NULL REFERENCES awards (id) ON DELETE CASCADE,
    rev         INTEGER NOT NULL,
    snapshot    TEXT NOT NULL,
    source      TEXT NOT NULL,         -- create | edit | restore
    actor       TEXT NOT NULL,
    note        TEXT,
    at          TEXT NOT NULL,
    UNIQUE (award_id, rev)
);
