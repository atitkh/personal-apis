-- Name index S4a: papers and projects keep their own aliases (a JSON array, same limits as entity aliases), seeded by
-- copying those of each record's mirror entity. Nothing is removed from the entities.
ALTER TABLE papers ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
UPDATE papers SET aliases = COALESCE((SELECT e.aliases FROM entities e WHERE e.id = papers.entity_id), '[]');
UPDATE projects SET aliases = COALESCE((SELECT e.aliases FROM entities e WHERE e.id = projects.entity_id), '[]');

DROP TRIGGER name_index_papers_update;
CREATE TRIGGER name_index_papers_update AFTER UPDATE OF title, aliases, entity_id ON papers BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

DROP TRIGGER name_index_projects_update;
CREATE TRIGGER name_index_projects_update AFTER UPDATE OF title, slug, aliases, entity_id ON projects BEGIN
    UPDATE name_index_state SET version = version + 1;
END;

UPDATE name_index_state SET version = version + 1;
