-- Machines S5a: a machine owns its name, aliases, kind, slug and description (the entity's notes), copied from its device or
-- network entity. Nothing is removed. The entity is kept in step: while it exists, a change to it (from either side) is copied to the
-- record by machines_follow_entity. Slugs are made in JS (services/machines.js fillSlugs): NULL means "not made yet".
-- A migration that rebuilds `entities` again has to recreate the three machines triggers.
ALTER TABLE machines ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE machines ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
ALTER TABLE machines ADD COLUMN kind TEXT NOT NULL DEFAULT 'device';
ALTER TABLE machines ADD COLUMN slug TEXT;
ALTER TABLE machines ADD COLUMN description TEXT;
CREATE UNIQUE INDEX machines_slug ON machines (slug);
UPDATE machines SET (name, aliases, kind, description) = (SELECT e.name, e.aliases, e.kind, e.notes FROM entities e WHERE e.id = machines.entity_id);

DROP TRIGGER machines_from_entity_insert;
CREATE TRIGGER machines_from_entity_insert AFTER INSERT ON entities WHEN NEW.kind IN ('device', 'network') BEGIN
    INSERT INTO machines (entity_id, current_rev, created_at, updated_at, updated_by, name, aliases, kind, description)
        SELECT NEW.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'entity', NEW.name, NEW.aliases, NEW.kind, NEW.notes
        WHERE NOT EXISTS (SELECT 1 FROM machines WHERE entity_id = NEW.id);
    INSERT INTO machine_revisions (machine_id, rev, snapshot, source, actor, note, at)
        SELECT m.id, 1, json_object('role', NULL, 'os', NULL, 'cpu', NULL, 'ram', NULL, 'gpu', NULL, 'storage', NULL, 'site', NULL, 'owner', NULL, 'access_notes', NULL, 'vault_ref', NULL),
               'create', 'entity', NULL, m.created_at
        FROM machines m WHERE m.entity_id = NEW.id AND NOT EXISTS (SELECT 1 FROM machine_revisions r WHERE r.machine_id = m.id);
END;

DROP TRIGGER machines_from_entity_kind;
CREATE TRIGGER machines_from_entity_kind AFTER UPDATE OF kind ON entities WHEN NEW.kind IN ('device', 'network') BEGIN
    INSERT INTO machines (entity_id, current_rev, created_at, updated_at, updated_by, name, aliases, kind, description)
        SELECT NEW.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'entity', NEW.name, NEW.aliases, NEW.kind, NEW.notes
        WHERE NOT EXISTS (SELECT 1 FROM machines WHERE entity_id = NEW.id);
    INSERT INTO machine_revisions (machine_id, rev, snapshot, source, actor, note, at)
        SELECT m.id, 1, json_object('role', NULL, 'os', NULL, 'cpu', NULL, 'ram', NULL, 'gpu', NULL, 'storage', NULL, 'site', NULL, 'owner', NULL, 'access_notes', NULL, 'vault_ref', NULL),
               'create', 'entity', NULL, m.created_at
        FROM machines m WHERE m.entity_id = NEW.id AND NOT EXISTS (SELECT 1 FROM machine_revisions r WHERE r.machine_id = m.id);
END;

CREATE TRIGGER machines_follow_entity AFTER UPDATE OF name, aliases, kind, notes ON entities BEGIN
    UPDATE machines SET slug = CASE WHEN name = NEW.name THEN slug ELSE NULL END,
        name = NEW.name, aliases = NEW.aliases, kind = NEW.kind, description = NEW.notes WHERE entity_id = NEW.id;
END;

DROP TRIGGER name_index_machines_insert;
CREATE TRIGGER name_index_machines_insert AFTER INSERT ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

DROP TRIGGER name_index_machines_update;
CREATE TRIGGER name_index_machines_update AFTER UPDATE OF name, aliases, kind ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

DROP TRIGGER name_index_machines_delete;
CREATE TRIGGER name_index_machines_delete AFTER DELETE ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;
