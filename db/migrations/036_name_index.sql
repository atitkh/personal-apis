-- Name index (S1): one row per name or alias of every record that can be referred to by name. Derived data, rebuilt from
-- scratch by services/nameIndex.js whenever `version` (bumped by the triggers below) is past `built`. A later migration
-- that rebuilds one of these source tables must recreate its triggers.
CREATE TABLE name_index (
    domain      TEXT NOT NULL,
    record_id   TEXT NOT NULL,
    name        TEXT NOT NULL,
    name_norm   TEXT NOT NULL,
    is_alias    INTEGER NOT NULL DEFAULT 0,
    kind_label  TEXT,
    PRIMARY KEY (domain, record_id, name_norm)
);
CREATE INDEX name_index_norm ON name_index (name_norm);

CREATE TABLE name_index_state (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL,
    built   INTEGER NOT NULL
);
INSERT INTO name_index_state (id, version, built) VALUES (1, 1, 0);

CREATE TRIGGER name_index_entities_insert AFTER INSERT ON entities BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_entities_update AFTER UPDATE OF name, aliases, kind ON entities BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_entities_delete AFTER DELETE ON entities BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_notes_insert AFTER INSERT ON notes BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_notes_update AFTER UPDATE OF title, kind, removed_at ON notes BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_notes_delete AFTER DELETE ON notes BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_papers_insert AFTER INSERT ON papers BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_papers_update AFTER UPDATE OF title, entity_id ON papers BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_papers_delete AFTER DELETE ON papers BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_projects_insert AFTER INSERT ON projects BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_projects_update AFTER UPDATE OF title, slug, entity_id ON projects BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_projects_delete AFTER DELETE ON projects BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_machines_insert AFTER INSERT ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_machines_update AFTER UPDATE OF entity_id ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

CREATE TRIGGER name_index_machines_delete AFTER DELETE ON machines BEGIN
    UPDATE name_index_state SET version = version + 1;
END;
