-- Hub as the project card (stage 7b). 1. project_log: an append-only timeline per project (decision, shipped, blocker or a plain
-- note), one row per entry with the time it belongs to (`at`, UTC ISO), who wrote it and its text. Nothing over /hub or MCP edits or
-- removes an entry; entries go only with their project (permanent delete at the dashboard). 2. projects.brief: the short
-- "start here" text an agent reads first (at most 1500 characters, enforced here and in the service).
CREATE TABLE project_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('decision', 'shipped', 'blocker', 'note')),
    text        TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    actor       TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
CREATE INDEX project_log_project_at ON project_log (project_id, at DESC, id DESC);
CREATE INDEX project_log_type ON project_log (project_id, type, at DESC, id DESC);

ALTER TABLE projects ADD COLUMN brief TEXT CHECK (brief IS NULL OR length(brief) <= 1500);
