-- Wardrobe: the clothes and outfits the user owns, and a log of when each one was worn.
-- wardrobe_items holds the current state of one item; wardrobe_item_revisions stores every change (rev 1 = as first filed).
-- wardrobe_outfits groups items (wardrobe_outfit_items is the membership); wardrobe_wear has one row per wear,
-- against exactly one item or one outfit. worn_count and last_worn_on are kept on the rows and only move forward.
CREATE TABLE wardrobe_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    category TEXT,
    colours TEXT NOT NULL DEFAULT '[]',
    occasions TEXT NOT NULL DEFAULT '[]',
    fabrics TEXT NOT NULL DEFAULT '[]',
    tags TEXT NOT NULL DEFAULT '[]',
    size TEXT,
    brand TEXT,
    price REAL,
    notes TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
    worn_count INTEGER NOT NULL DEFAULT 0,
    last_worn_on TEXT CHECK (last_worn_on IS NULL OR last_worn_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    photo TEXT,
    source TEXT,
    source_id TEXT,
    current_rev INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
);
CREATE UNIQUE INDEX wardrobe_items_source ON wardrobe_items (source, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX wardrobe_items_status ON wardrobe_items (status);

CREATE TABLE wardrobe_item_revisions (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id  INTEGER NOT NULL REFERENCES wardrobe_items (id) ON DELETE CASCADE,
    rev      INTEGER NOT NULL,
    snapshot TEXT NOT NULL,         -- JSON of the editable fields and status
    source   TEXT NOT NULL,         -- create | edit | retire | restore
    actor    TEXT NOT NULL,
    note     TEXT,
    at       TEXT NOT NULL,
    UNIQUE (item_id, rev)
);

CREATE TABLE wardrobe_outfits (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT CHECK (name IS NULL OR length(name) <= 120),
    notes        TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
    worn_count   INTEGER NOT NULL DEFAULT 0,
    last_worn_on TEXT CHECK (last_worn_on IS NULL OR last_worn_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    source       TEXT,
    source_id    TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX wardrobe_outfits_source ON wardrobe_outfits (source, source_id) WHERE source_id IS NOT NULL;

CREATE TABLE wardrobe_outfit_items (
    outfit_id INTEGER NOT NULL REFERENCES wardrobe_outfits (id) ON DELETE CASCADE,
    item_id   INTEGER NOT NULL REFERENCES wardrobe_items (id) ON DELETE CASCADE,
    PRIMARY KEY (outfit_id, item_id)
);
CREATE INDEX wardrobe_outfit_items_item ON wardrobe_outfit_items (item_id);

CREATE TABLE wardrobe_wear (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    worn_on    TEXT NOT NULL CHECK (worn_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    item_id    INTEGER REFERENCES wardrobe_items (id) ON DELETE CASCADE,
    outfit_id  INTEGER REFERENCES wardrobe_outfits (id) ON DELETE CASCADE,
    note       TEXT,
    created_at TEXT NOT NULL,
    CHECK ((item_id IS NULL) <> (outfit_id IS NULL))
);
CREATE INDEX wardrobe_wear_worn_on ON wardrobe_wear (worn_on);
