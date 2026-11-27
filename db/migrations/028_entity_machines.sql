-- Machine registry (stage 5a). Entity kinds gain `device` and `network`; the projects service validates each location and
-- deployment host against them (services/projects.js).
--
-- 1. The kind CHECK of `entities` cannot be altered in place, so the table is rebuilt the way the SQLite docs describe
--    (create new, copy, drop, rename). Foreign keys are switched off for it: with them on, the DROP would cascade into
--    entity_revisions and fire the links_gone_entities trigger, deleting history and links. db/index.js reads the first
--    PRAGMA line below and switches enforcement off before the migration transaction (a pragma inside a transaction does
--    nothing), checks foreign_key_check afterwards and switches it back on. ids, sequence, rows, revisions and links stay.
-- 2. Data step: entities whose notes start with "Device." become kind device, "Network." kind network (only rows that are
--    kind other now; notes, names and links untouched). Two tailnet hostnames named in the notes become aliases where
--    missing (atit-pc is the entity's own name and orangepizero3w is already an alias). Every row this changes gets one new
--    revision (source migration) so a restore never brings the old kind back by surprise. Running it again changes nothing.
PRAGMA foreign_keys = OFF;

CREATE TABLE entities_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('person', 'project', 'organization', 'topic', 'device', 'network', 'other')),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    aliases     TEXT NOT NULL DEFAULT '[]',
    notes       TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
    current_rev INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    updated_by  TEXT NOT NULL
);
INSERT INTO entities_new (id, kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by)
    SELECT id, kind, name, aliases, notes, current_rev, created_at, updated_at, updated_by FROM entities;
-- keep the AUTOINCREMENT counter (ids of deleted rows are never reused)
DELETE FROM sqlite_sequence WHERE name = 'entities_new';
INSERT INTO sqlite_sequence (name, seq) SELECT 'entities_new', seq FROM sqlite_sequence WHERE name = 'entities';
DROP TABLE entities;
ALTER TABLE entities_new RENAME TO entities;
CREATE UNIQUE INDEX entities_kind_name ON entities (kind, name COLLATE NOCASE);
CREATE TRIGGER links_gone_entities AFTER DELETE ON entities BEGIN
    DELETE FROM links WHERE (from_domain = 'entities' AND from_id = CAST(OLD.id AS TEXT)) OR (to_domain = 'entities' AND to_id = CAST(OLD.id AS TEXT));
END;

-- Data step. _e028 collects the ids this migration changes.
CREATE TEMP TABLE _e028 (id INTEGER PRIMARY KEY);
CREATE TEMP TABLE _a028 (name TEXT NOT NULL, alias TEXT NOT NULL);
INSERT INTO _a028 (name, alias) VALUES ('MacBook Air M2', 'atits-macbook-air'), ('Meta Quest 3', 'quest-3');

INSERT OR IGNORE INTO _e028 (id)
    SELECT id FROM entities WHERE kind = 'other' AND (substr(notes, 1, 7) = 'Device.' OR substr(notes, 1, 8) = 'Network.');
UPDATE entities SET kind = CASE WHEN substr(notes, 1, 7) = 'Device.' THEN 'device' ELSE 'network' END
    WHERE kind = 'other' AND (substr(notes, 1, 7) = 'Device.' OR substr(notes, 1, 8) = 'Network.');

INSERT OR IGNORE INTO _e028 (id)
    SELECT e.id FROM entities e JOIN _a028 a ON lower(e.name) = lower(a.name)
    WHERE e.kind = 'device' AND lower(e.name) <> lower(a.alias) AND json_array_length(e.aliases) < 10
      AND NOT EXISTS (SELECT 1 FROM json_each(e.aliases) j WHERE lower(j.value) = lower(a.alias));
UPDATE entities SET aliases = json_insert(aliases, '$[#]', (SELECT a.alias FROM _a028 a WHERE lower(a.name) = lower(entities.name)))
    WHERE kind = 'device' AND id IN (SELECT id FROM _e028)
      AND EXISTS (SELECT 1 FROM _a028 a WHERE lower(a.name) = lower(entities.name) AND lower(entities.name) <> lower(a.alias)
          AND NOT EXISTS (SELECT 1 FROM json_each(entities.aliases) j WHERE lower(j.value) = lower(a.alias)));

UPDATE entities SET current_rev = current_rev + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'migration'
    WHERE id IN (SELECT id FROM _e028);
INSERT INTO entity_revisions (entity_id, rev, snapshot, source, actor, note, at)
    SELECT id, current_rev, json_object('kind', kind, 'name', name, 'aliases', json(aliases), 'notes', notes), 'migration', 'migration',
           'Machine registry: kind and hostname aliases', updated_at
    FROM entities WHERE id IN (SELECT id FROM _e028);

DROP TABLE _e028;
DROP TABLE _a028;
PRAGMA foreign_keys = ON;
