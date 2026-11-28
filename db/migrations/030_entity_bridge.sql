-- Entity bridge (stage 7a). 1. Entity kinds gain `service` (the entities table is rebuilt as in migration 028: foreign keys
-- off around the transaction, ids, rows, revisions and links stay). 2. projects.entity_id points a project record at the
-- project-kind entity that stands for it (nullable, unique where set; deleting the entity leaves the record unlinked).
-- 3. Data step: the hub's own infrastructure entities become kind `service` by name; each changed row gets one revision
-- (source migration). Running it again changes nothing. Linking records to entities is done by services/entityBridge.js.
PRAGMA foreign_keys = OFF;

CREATE TABLE entities_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('person', 'project', 'organization', 'topic', 'device', 'network', 'service', 'other')),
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
DELETE FROM sqlite_sequence WHERE name = 'entities_new';
INSERT INTO sqlite_sequence (name, seq) SELECT 'entities_new', seq FROM sqlite_sequence WHERE name = 'entities';
DROP TABLE entities;
ALTER TABLE entities_new RENAME TO entities;
CREATE UNIQUE INDEX entities_kind_name ON entities (kind, name COLLATE NOCASE);
CREATE TRIGGER links_gone_entities AFTER DELETE ON entities BEGIN
    DELETE FROM links WHERE (from_domain = 'entities' AND from_id = CAST(OLD.id AS TEXT)) OR (to_domain = 'entities' AND to_id = CAST(OLD.id AS TEXT));
END;

ALTER TABLE projects ADD COLUMN entity_id INTEGER REFERENCES entities (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX projects_entity_id ON projects (entity_id) WHERE entity_id IS NOT NULL;

-- Merge ledger (services/entityBridge.js): when an entity is merged into another, the merged-away entity's last state and
-- all of its revisions are kept here as JSON, so nothing is lost when its row goes. Names are content: only the admin
-- dashboard reads this table, audit rows carry ids and counts.
CREATE TABLE entity_merges (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id         INTEGER NOT NULL,
    into_id         INTEGER NOT NULL,
    from_snapshot   TEXT NOT NULL,
    from_revisions  TEXT NOT NULL,
    links_moved     INTEGER NOT NULL,
    links_deduped   INTEGER NOT NULL,
    links_dropped   INTEGER NOT NULL,
    actor           TEXT NOT NULL,
    at              TEXT NOT NULL
);

-- Data step. _e030 collects the ids this migration recolors (kind project, exact name, case-insensitive).
CREATE TEMP TABLE _e030 (id INTEGER PRIMARY KEY);
INSERT OR IGNORE INTO _e030 (id)
    SELECT id FROM entities WHERE kind = 'project'
      AND lower(name) IN ('gitea', 'home assistant', 'pi-hole', 'ollama', 'vaultwarden', 'media stack', 'openclaw gateway')
      AND NOT EXISTS (SELECT 1 FROM entities s WHERE s.kind = 'service' AND lower(s.name) = lower(entities.name));
UPDATE entities SET kind = 'service' WHERE id IN (SELECT id FROM _e030);
UPDATE entities SET current_rev = current_rev + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'migration'
    WHERE id IN (SELECT id FROM _e030);
INSERT INTO entity_revisions (entity_id, rev, snapshot, source, actor, note, at)
    SELECT id, current_rev, json_object('kind', kind, 'name', name, 'aliases', json(aliases), 'notes', notes), 'migration', 'migration',
           'Entity bridge: kind service', updated_at
    FROM entities WHERE id IN (SELECT id FROM _e030);
DROP TABLE _e030;
PRAGMA foreign_keys = ON;
