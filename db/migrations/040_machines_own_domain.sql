-- Machines S5b: machines are their own domain, no longer a mirror of a device/network entity.
-- 1. machines is rebuilt WITHOUT the foreign key to entities (a removed entity no longer takes its machine with it) and every
--    record takes its entity's id as its own id. That id was already the machine's public id (links machines:N, graph, search,
--    embeddings, briefing item ids, project location/deployment host_id), so nothing stored elsewhere changes number.
--    entity_id stays as the LEGACY entity id (same number; NULL for machines made after this), used only to resolve old entities:N.
--    New machines get ids above every entity id handed out before this migration (no new machine reuses an old entity's number).
-- 2. machine_revisions follow the new ids. machine_status is rebuilt keyed by machine_id (no foreign key to entities).
--    machine_suggestions.entity_id and machine_prunes.entity_id become machine_id (same numbers).
-- 3. The triggers that made a machine for every device/network entity and kept it in step are dropped: the machine record owns
--    its name, aliases, kind and description. A removed machine takes its links with it (links_gone_machines).
-- 4. entity_redirects may point at machines too (scripts/machines-apply.js files old entity id -> machine).
-- The device/network entities themselves are removed by scripts/machines-apply.js, not here.
PRAGMA foreign_keys = OFF;

DROP TRIGGER IF EXISTS machines_from_entity_insert;
DROP TRIGGER IF EXISTS machines_from_entity_kind;
DROP TRIGGER IF EXISTS machines_follow_entity;
DROP TRIGGER IF EXISTS name_index_machines_insert;
DROP TRIGGER IF EXISTS name_index_machines_update;
DROP TRIGGER IF EXISTS name_index_machines_delete;

CREATE TEMP TABLE _m040 AS SELECT id AS old_id, entity_id AS new_id FROM machines;

CREATE TABLE machines_new (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id    INTEGER UNIQUE,
    name         TEXT NOT NULL DEFAULT '',
    aliases      TEXT NOT NULL DEFAULT '[]',
    kind         TEXT NOT NULL DEFAULT 'device',
    slug         TEXT,
    description  TEXT,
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
INSERT INTO machines_new (id, entity_id, name, aliases, kind, slug, description, role, os, cpu, ram, gpu, storage, site, owner,
        access_notes, vault_ref, current_rev, created_at, updated_at, updated_by)
    SELECT entity_id, entity_id, name, aliases, kind, slug, description, role, os, cpu, ram, gpu, storage, site, owner,
        access_notes, vault_ref, current_rev, created_at, updated_at, updated_by
    FROM machines ORDER BY entity_id;

CREATE TABLE machine_revisions_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id  INTEGER NOT NULL REFERENCES machines (id) ON DELETE CASCADE,
    rev         INTEGER NOT NULL,
    snapshot    TEXT NOT NULL,
    source      TEXT NOT NULL,
    actor       TEXT NOT NULL,
    note        TEXT,
    at          TEXT NOT NULL,
    UNIQUE (machine_id, rev)
);
INSERT INTO machine_revisions_new (id, machine_id, rev, snapshot, source, actor, note, at)
    SELECT r.id, m.new_id, r.rev, r.snapshot, r.source, r.actor, r.note, r.at
    FROM machine_revisions r JOIN _m040 m ON m.old_id = r.machine_id ORDER BY r.id;

DROP TABLE machine_revisions;
DROP TABLE machines;
ALTER TABLE machines_new RENAME TO machines;
ALTER TABLE machine_revisions_new RENAME TO machine_revisions;
CREATE UNIQUE INDEX machines_slug ON machines (slug);
CREATE UNIQUE INDEX machines_kind_name ON machines (kind, name COLLATE NOCASE);

-- New machine ids start above every entity id handed out so far.
INSERT INTO sqlite_sequence (name, seq) SELECT 'machines', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'machines');
UPDATE sqlite_sequence SET seq = MAX(
        COALESCE((SELECT MAX(id) FROM machines), 0),
        COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'entities'), 0),
        COALESCE((SELECT MAX(id) FROM entities), 0))
    WHERE name = 'machines';

CREATE TABLE machine_status_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id  INTEGER NOT NULL UNIQUE REFERENCES machines (id) ON DELETE CASCADE,
    ts_node_id  TEXT NOT NULL UNIQUE,
    ts_hostname TEXT,
    dns_name    TEXT,
    os          TEXT,
    online      INTEGER NOT NULL DEFAULT 0 CHECK (online IN (0, 1)),
    last_seen   TEXT,
    tailnet_ips TEXT NOT NULL DEFAULT '[]',
    exit_node   INTEGER NOT NULL DEFAULT 0 CHECK (exit_node IN (0, 1)),
    in_peer_list INTEGER NOT NULL DEFAULT 1 CHECK (in_peer_list IN (0, 1)),
    synced_at   TEXT NOT NULL
);
INSERT INTO machine_status_new (id, machine_id, ts_node_id, ts_hostname, dns_name, os, online, last_seen, tailnet_ips, exit_node, in_peer_list, synced_at)
    SELECT s.id, s.entity_id, s.ts_node_id, s.ts_hostname, s.dns_name, s.os, s.online, s.last_seen, s.tailnet_ips, s.exit_node, s.in_peer_list, s.synced_at
    FROM machine_status s WHERE s.entity_id IN (SELECT id FROM machines) ORDER BY s.id;
DROP TABLE machine_status;
ALTER TABLE machine_status_new RENAME TO machine_status;

ALTER TABLE machine_suggestions RENAME COLUMN entity_id TO machine_id;
ALTER TABLE machine_prunes RENAME COLUMN entity_id TO machine_id;

CREATE TRIGGER name_index_machines_insert AFTER INSERT ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;
CREATE TRIGGER name_index_machines_update AFTER UPDATE OF name, aliases, kind ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;
CREATE TRIGGER name_index_machines_delete AFTER DELETE ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;
CREATE TRIGGER links_gone_machines AFTER DELETE ON machines BEGIN
    DELETE FROM links WHERE (from_domain = 'machines' AND from_id = CAST(OLD.id AS TEXT)) OR (to_domain = 'machines' AND to_id = CAST(OLD.id AS TEXT));
END;

CREATE TABLE entity_redirects_new (
    entity_id    INTEGER PRIMARY KEY,
    domain       TEXT NOT NULL CHECK (domain IN ('papers', 'projects', 'machines')),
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
INSERT INTO entity_redirects_new SELECT * FROM entity_redirects;
DROP TABLE entity_redirects;
ALTER TABLE entity_redirects_new RENAME TO entity_redirects;
CREATE INDEX entity_redirects_record ON entity_redirects (domain, record_rowid);

UPDATE name_index_state SET version = version + 1;
DROP TABLE _m040;
