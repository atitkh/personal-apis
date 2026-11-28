-- Stage 6a. One category list for the projects domain AND the public portfolio, and "does not apply" facets on a project.
--
-- 1. project_categories: the catalog (services/projectCategories.js). projects.categories values are catalog names. Seeded from the
--    portfolio file's main_categories in their order, without the synthetic 'All'. file_owned = 1 marks the categories that entries
--    kept in atit.json (press, talks, events, publications) use: they cannot be renamed or deleted from the dashboard.
--    A project that already holds a category name the catalog does not know gets it added (at the end), so nothing it says is lost.
-- 2. kind is retired from the UI and API (the column stays, never written again). Backfill check: a project whose kind names a
--    catalog category (ar-vr -> AR/VR, agents-bots -> Agents & Bots) and does not hold it yet gets it appended. Running it again
--    changes nothing.
-- 3. projects.na: JSON list of the facets that do not apply to a project (no_repo, no_location, not_deployed). Default empty: a
--    facet is never assumed not to apply.
CREATE TABLE project_categories (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
    sort        INTEGER NOT NULL DEFAULT 0,
    file_owned  INTEGER NOT NULL DEFAULT 0 CHECK (file_owned IN (0, 1)),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX project_categories_name ON project_categories (name COLLATE NOCASE);

INSERT INTO project_categories (name, sort, file_owned, created_at, updated_at) VALUES
    ('AR/VR', 1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('ML', 2, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('Game', 3, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('Webapp', 4, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('Agents & Bots', 5, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('Design', 6, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('Research', 7, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('In the Media', 8, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('Community Engagements', 9, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- Names projects hold that the catalog does not know (and that are not the synthetic 'All').
INSERT OR IGNORE INTO project_categories (name, sort, file_owned, created_at, updated_at)
SELECT j.value, 100 + ROW_NUMBER() OVER (ORDER BY j.value), 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (SELECT DISTINCT je.value AS value FROM projects p, json_each(p.categories) je
      WHERE typeof(je.value) = 'text' AND trim(je.value) <> '' AND length(je.value) <= 40 AND lower(je.value) <> 'all') j;

-- kind -> category (kind slug = the name lowercased, '/', '&' and spaces becoming '-').
UPDATE projects
SET categories = json_insert(categories, '$[#]', (
        SELECT c.name FROM project_categories c
        WHERE lower(replace(replace(replace(replace(c.name, ' & ', '-'), '/', '-'), '&', '-'), ' ', '-')) = projects.kind LIMIT 1))
WHERE kind IS NOT NULL
  AND EXISTS (SELECT 1 FROM project_categories c
              WHERE lower(replace(replace(replace(replace(c.name, ' & ', '-'), '/', '-'), '&', '-'), ' ', '-')) = projects.kind)
  AND NOT EXISTS (SELECT 1 FROM json_each(projects.categories) je JOIN project_categories c ON c.name = je.value
                  WHERE lower(replace(replace(replace(replace(c.name, ' & ', '-'), '/', '-'), '&', '-'), ' ', '-')) = projects.kind);

ALTER TABLE projects ADD COLUMN na TEXT NOT NULL DEFAULT '[]';
