-- Name index S4b: papers and projects stop having mirror entities. scripts/name-index-apply.js moves each mirror's links,
-- aliases and notes to its record and removes the entity; this table keeps old entity id -> record, so a stored
-- entities:N (a link, [[entities:N]] text, an agent asking for entity N) still reaches the thing it meant. Entity ids are
-- AUTOINCREMENT, so a removed id is never given to a new entity. The record is kept by row id (a slug can change).
-- via: mirror (the entity stood for the record) or merge (an entity merged earlier into a mirror).
-- snapshot / revisions: the entity's last state and its entity_revisions (they would cascade away with the row);
-- notes: entity notes that found no field on the record to go to (null when they were moved).
CREATE TABLE entity_redirects (
    entity_id    INTEGER PRIMARY KEY,
    domain       TEXT NOT NULL CHECK (domain IN ('papers', 'projects')),
    record_rowid INTEGER NOT NULL,
    record_slug  TEXT NOT NULL,
    via          TEXT NOT NULL DEFAULT 'mirror' CHECK (via IN ('mirror', 'merge')),
    name         TEXT,
    kind         TEXT,
    aliases      TEXT,
    notes        TEXT,
    snapshot     TEXT,
    revisions    TEXT,
    moved_at     TEXT NOT NULL,
    moved_by     TEXT NOT NULL
);
CREATE INDEX entity_redirects_record ON entity_redirects (domain, record_rowid);

-- A suggestion accepted as a mirror entity keeps pointing at what it meant: the record (domain, slug).
ALTER TABLE entity_suggestions ADD COLUMN resolved_domain TEXT;
ALTER TABLE entity_suggestions ADD COLUMN resolved_record_id TEXT;
