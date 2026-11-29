-- Machines (stage 9, services/machines.js): one record per device or network entity holding what the entity's free-text notes
-- used to say, as fields (role, os, cpu, ram, gpu, storage, site, owner, access_notes, vault_ref). Every field may stay empty:
-- not every machine has a GPU, an owner or a vault item, and nothing is marked missing.
-- The record follows its entity: it is created by the triggers below whenever an entity of kind device or network appears (a
-- new entity, a Tailscale accept, a kind change to device or network) and goes with the entity (ON DELETE CASCADE). A kind change
-- AWAY from device/network keeps the row (reads join the entity and skip it) so changing back loses nothing.
-- The hosts view (which projects live or run on a machine) and the Tailscale state are computed on read from projects and
-- machine_status; nothing of them is stored here. vault_ref is the NAME of a vault item, never a secret (services/machines.js refuses
-- secret-looking text). A migration that rebuilds `entities` again has to recreate the two triggers.
CREATE TABLE machines (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id    INTEGER NOT NULL UNIQUE REFERENCES entities (id) ON DELETE CASCADE,
    role         TEXT,
    os           TEXT,
    cpu          TEXT,
    ram          TEXT,
    gpu          TEXT,
    storage      TEXT,
    site         TEXT CHECK (site IS NULL OR site IN ('home', 'lab', 'cloud', 'portable')),
    owner        TEXT,
    access_notes TEXT,
    vault_ref    TEXT,
    current_rev  INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    updated_by   TEXT NOT NULL
);

CREATE TABLE machine_revisions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id  INTEGER NOT NULL REFERENCES machines (id) ON DELETE CASCADE,
    rev         INTEGER NOT NULL,
    snapshot    TEXT NOT NULL,         -- JSON of the editable fields
    source      TEXT NOT NULL,         -- create | edit | restore | import
    actor       TEXT NOT NULL,
    note        TEXT,
    at          TEXT NOT NULL,
    UNIQUE (machine_id, rev)
);

-- Like the other domains: deleting a machine's entity removes the links to it (links_gone_entities, migration 030). A machine is
-- linked by its entity id, so nothing else is needed here.

-- Auto-create. Rev 1 = the empty record as created ('entity' is the actor: the entity's own change made it).
CREATE TRIGGER machines_from_entity_insert AFTER INSERT ON entities WHEN NEW.kind IN ('device', 'network') BEGIN
    INSERT INTO machines (entity_id, current_rev, created_at, updated_at, updated_by)
        SELECT NEW.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'entity'
        WHERE NOT EXISTS (SELECT 1 FROM machines WHERE entity_id = NEW.id);
    INSERT INTO machine_revisions (machine_id, rev, snapshot, source, actor, note, at)
        SELECT m.id, 1, json_object('role', NULL, 'os', NULL, 'cpu', NULL, 'ram', NULL, 'gpu', NULL, 'storage', NULL, 'site', NULL, 'owner', NULL, 'access_notes', NULL, 'vault_ref', NULL),
               'create', 'entity', NULL, m.created_at
        FROM machines m WHERE m.entity_id = NEW.id AND NOT EXISTS (SELECT 1 FROM machine_revisions r WHERE r.machine_id = m.id);
END;

CREATE TRIGGER machines_from_entity_kind AFTER UPDATE OF kind ON entities WHEN NEW.kind IN ('device', 'network') BEGIN
    INSERT INTO machines (entity_id, current_rev, created_at, updated_at, updated_by)
        SELECT NEW.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'entity'
        WHERE NOT EXISTS (SELECT 1 FROM machines WHERE entity_id = NEW.id);
    INSERT INTO machine_revisions (machine_id, rev, snapshot, source, actor, note, at)
        SELECT m.id, 1, json_object('role', NULL, 'os', NULL, 'cpu', NULL, 'ram', NULL, 'gpu', NULL, 'storage', NULL, 'site', NULL, 'owner', NULL, 'access_notes', NULL, 'vault_ref', NULL),
               'create', 'entity', NULL, m.created_at
        FROM machines m WHERE m.entity_id = NEW.id AND NOT EXISTS (SELECT 1 FROM machine_revisions r WHERE r.machine_id = m.id);
END;

-- Backfill: every existing device and network entity gets its (empty) record. Running it again changes nothing.
INSERT INTO machines (entity_id, current_rev, created_at, updated_at, updated_by)
    SELECT id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'migration'
    FROM entities WHERE kind IN ('device', 'network') AND id NOT IN (SELECT entity_id FROM machines) ORDER BY id;
INSERT INTO machine_revisions (machine_id, rev, snapshot, source, actor, note, at)
    SELECT m.id, 1, json_object('role', NULL, 'os', NULL, 'cpu', NULL, 'ram', NULL, 'gpu', NULL, 'storage', NULL, 'site', NULL, 'owner', NULL, 'access_notes', NULL, 'vault_ref', NULL),
           'create', m.updated_by, 'Machines migration: record created for the entity', m.created_at
    FROM machines m WHERE NOT EXISTS (SELECT 1 FROM machine_revisions r WHERE r.machine_id = m.id);
