-- Portfolio entries that are neither a project nor a paper: press, talks, events (services/portfolioEntries.js). Until now they lived only in
-- atit.json; scripts/portfolio-entries-import.js files them here. The columns are the public ones of `projects`, so the public serializer
-- (services/portfolioProjection.js entryOf) reads both alike. public_id is on the one number line shared with projects and papers.
CREATE TABLE portfolio_entries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id   INTEGER,                            -- given at the first showing, never changed or reused
    published   INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
    title       TEXT NOT NULL,
    summary     TEXT,
    page_md     TEXT,
    tech        TEXT NOT NULL DEFAULT '[]',
    categories  TEXT NOT NULL DEFAULT '[]',
    date_text   TEXT,
    date_sort   TEXT,
    image       TEXT,
    video       TEXT,
    links       TEXT NOT NULL DEFAULT '[]',
    doi         TEXT,
    extras      TEXT NOT NULL DEFAULT '{}',
    current_rev INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    updated_by  TEXT NOT NULL
);
CREATE UNIQUE INDEX portfolio_entries_public_id ON portfolio_entries (public_id) WHERE public_id IS NOT NULL;

CREATE TABLE portfolio_entry_revisions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id    INTEGER NOT NULL REFERENCES portfolio_entries (id) ON DELETE CASCADE,
    rev         INTEGER NOT NULL,
    snapshot    TEXT NOT NULL,
    source      TEXT NOT NULL,         -- create | edit | restore | import
    actor       TEXT NOT NULL,
    note        TEXT,
    at          TEXT NOT NULL,
    UNIQUE (entry_id, rev)
);

-- Public ids of deleted records: never given again, and the old copy atit.json may still hold under that id is not served.
CREATE TABLE portfolio_retired_ids (public_id INTEGER PRIMARY KEY);
CREATE TRIGGER portfolio_retire_entry AFTER DELETE ON portfolio_entries WHEN OLD.public_id IS NOT NULL BEGIN
    INSERT OR IGNORE INTO portfolio_retired_ids VALUES (OLD.public_id);
END;
CREATE TRIGGER portfolio_retire_project AFTER DELETE ON projects WHEN OLD.public_id IS NOT NULL BEGIN
    INSERT OR IGNORE INTO portfolio_retired_ids VALUES (OLD.public_id);
END;
CREATE TRIGGER portfolio_retire_paper AFTER DELETE ON papers WHEN OLD.public_id IS NOT NULL BEGIN
    INSERT OR IGNORE INTO portfolio_retired_ids VALUES (OLD.public_id);
END;
