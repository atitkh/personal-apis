-- Projects: the private source of truth for all of Atit's projects (services/projects.js). A project has PUBLIC fields
-- (title, summary, page_md, tech, categories, date_text/date_sort, image, video, links, doi, extras: the shape the public
-- portfolio uses) and PRIVATE fields (status, kind, repos, locations, deployments, commands, notes, ...). `published`
-- says whether the public fields feed the portfolio; it is settable only through the admin API (never /hub or MCP), and
-- the public fields of a published project are admin-only to change. The public site itself is NOT changed by this
-- migration. List-valued fields are JSON arrays; extras is a JSON object (extras._legacy holds import bookkeeping).
-- Content never goes into audit rows. slug is the hub-side id (REST, MCP, links) and never changes once filed;
-- public_id is the site's existing integer id (imported projects keep theirs; a new one is assigned at first publish).
CREATE TABLE projects (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    slug            TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 40),
    public_id       INTEGER,
    published       INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
    -- public fields
    title           TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    summary         TEXT,
    page_md         TEXT,
    tech            TEXT NOT NULL DEFAULT '[]',
    categories      TEXT NOT NULL DEFAULT '[]',
    date_text       TEXT,
    date_sort       TEXT,
    image           TEXT,
    video           TEXT,
    links           TEXT NOT NULL DEFAULT '[]',
    doi             TEXT,
    extras          TEXT NOT NULL DEFAULT '{}',
    -- private fields
    status          TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'active', 'paused', 'shipped', 'archived')),
    kind            TEXT,
    repos           TEXT NOT NULL DEFAULT '[]',
    locations       TEXT NOT NULL DEFAULT '[]',
    deployments     TEXT NOT NULL DEFAULT '[]',
    commands        TEXT NOT NULL DEFAULT '[]',
    stack_notes     TEXT,
    gotchas         TEXT,
    notes_md        TEXT,
    next_step       TEXT,
    collaborators   TEXT NOT NULL DEFAULT '[]',
    discord_thread_id TEXT,
    card_path       TEXT,
    vault_ref       TEXT,
    started_on      TEXT,
    last_touched_at TEXT,
    current_rev     INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    updated_by      TEXT NOT NULL
);
CREATE UNIQUE INDEX projects_slug ON projects (slug COLLATE NOCASE);
CREATE UNIQUE INDEX projects_public_id ON projects (public_id) WHERE public_id IS NOT NULL;
CREATE INDEX projects_status ON projects (status, published);

-- Every version of a project: the editable fields as they were after the change (published is shown for reference but a
-- restore never changes it). Revision 1 is what was first filed and is never rewritten; a restore is a new revision.
CREATE TABLE project_revisions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    rev         INTEGER NOT NULL,
    snapshot    TEXT NOT NULL,         -- JSON of the editable fields
    source      TEXT NOT NULL,         -- create | edit | restore | note | import | publish
    actor       TEXT NOT NULL,
    note        TEXT,
    at          TEXT NOT NULL,
    UNIQUE (project_id, rev)
);

-- Like the other domains (migration 021): deleting a project for good removes its links (linked by slug).
CREATE TRIGGER links_gone_projects AFTER DELETE ON projects BEGIN
    DELETE FROM links WHERE (from_domain = 'projects' AND from_id = OLD.slug) OR (to_domain = 'projects' AND to_id = OLD.slug);
END;
