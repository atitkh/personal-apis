-- Live repo activity for a project's Gitea repos (services/projectsGitea.js), a cache filled by the hub's own read-only
-- Gitea calls. One row per project and repo (owner/name as the project lists it). PRIVATE: commit messages, authors and
-- repo names are shown only through the admin API and the project `get` (REST/MCP); the public portfolio never reads this
-- table. The Gitea token is read from the environment at call time and is never stored here or anywhere else.
-- fetched_at is the last attempt, ok_at the last success; on an error the earlier values stay and `error` is a short
-- code (not_found, unauthorized, timeout, ...), never a response body. recent_commits is a JSON array of
-- { sha (7 chars), message (first line), author, at }; branches a JSON array of names.
CREATE TABLE project_repo_activity (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id          INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    repo_full_name      TEXT NOT NULL,
    default_branch      TEXT,
    last_commit_sha     TEXT,
    last_commit_message TEXT,
    last_commit_author  TEXT,
    last_commit_at      TEXT,
    commit_count_30d    INTEGER,
    open_issues         INTEGER,
    open_prs            INTEGER,
    latest_tag          TEXT,
    latest_release_at   TEXT,
    branches            TEXT NOT NULL DEFAULT '[]',
    recent_commits      TEXT NOT NULL DEFAULT '[]',
    fetched_at          TEXT NOT NULL,
    ok_at               TEXT,
    error               TEXT,
    UNIQUE (project_id, repo_full_name)
);
CREATE INDEX project_repo_activity_fetched ON project_repo_activity (fetched_at);
