-- Papers (stage 1, services/papers.js). 1. Entity kinds gain `paper` (the entities table is rebuilt as in migrations 028 and 030:
-- foreign keys off around the transaction, ids, rows, revisions and links stay; the three triggers on entities are recreated:
-- links_gone_entities and the two machines triggers of migration 034). 2. papers: one record per paper (the files live in the
-- Papers-Hub git clone, not here), paper_revisions (field history, restore), paper_log (dated, append-only decision log),
-- paper_projects (linked projects, many to many). papers.entity_id points at the paper-kind entity that stands for it.
-- `overleaf` is reserved ({type, project_id, push_mode} or null); nothing reads it in stage 1.
PRAGMA foreign_keys = OFF;

CREATE TABLE entities_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('person', 'project', 'organization', 'topic', 'device', 'network', 'service', 'paper', 'other')),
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

-- Recreated as in migration 034 (the DROP above removed them).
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

CREATE TABLE papers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 40),
    title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
    status      TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'drafting', 'submitted', 'revision', 'accepted', 'published', 'archived')),
    venue       TEXT,
    deadline    TEXT,                               -- local date YYYY-MM-DD, never guessed
    co_authors  TEXT NOT NULL DEFAULT '[]',
    tags        TEXT NOT NULL DEFAULT '[]',
    brief       TEXT CHECK (brief IS NULL OR length(brief) <= 1500),
    next_step   TEXT,
    overleaf    TEXT,                               -- reserved: JSON {type, project_id, push_mode} or NULL
    entity_id   INTEGER REFERENCES entities (id) ON DELETE SET NULL,
    current_rev INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    updated_by  TEXT NOT NULL
);
CREATE UNIQUE INDEX papers_slug ON papers (slug COLLATE NOCASE);
CREATE UNIQUE INDEX papers_entity_id ON papers (entity_id) WHERE entity_id IS NOT NULL;
CREATE INDEX papers_status ON papers (status);

CREATE TABLE paper_revisions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id    INTEGER NOT NULL REFERENCES papers (id) ON DELETE CASCADE,
    rev         INTEGER NOT NULL,
    snapshot    TEXT NOT NULL,         -- JSON of the editable fields (projects = slugs of the linked projects)
    source      TEXT NOT NULL,         -- create | edit | restore | import
    actor       TEXT NOT NULL,
    note        TEXT,
    at          TEXT NOT NULL,
    UNIQUE (paper_id, rev)
);

CREATE TABLE paper_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id    INTEGER NOT NULL REFERENCES papers (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('decision', 'shipped', 'blocker', 'note')),
    text        TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    actor       TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
CREATE INDEX paper_log_paper_at ON paper_log (paper_id, at DESC, id DESC);

CREATE TABLE paper_projects (
    paper_id    INTEGER NOT NULL REFERENCES papers (id) ON DELETE CASCADE,
    project_id  INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    PRIMARY KEY (paper_id, project_id)
);
CREATE INDEX paper_projects_project ON paper_projects (project_id);

-- Like the other domains (migration 021): deleting a paper for good removes its links (linked by slug).
CREATE TRIGGER links_gone_papers AFTER DELETE ON papers BEGIN
    DELETE FROM links WHERE (from_domain = 'papers' AND from_id = OLD.slug) OR (to_domain = 'papers' AND to_id = OLD.slug);
END;
PRAGMA foreign_keys = ON;
