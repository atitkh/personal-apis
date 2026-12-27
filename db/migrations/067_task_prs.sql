-- The pull request of a task's result branch, as last read from Gitea (services/taskPrs.js). A copy: it can be dropped and read again.
CREATE TABLE task_prs (
    task_id         INTEGER PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
    repo            TEXT NOT NULL,                  -- owner/name
    number          INTEGER NOT NULL,
    url             TEXT,                           -- built from the project's repo address
    title           TEXT,
    state           TEXT NOT NULL CHECK (state IN ('open', 'merged', 'closed')),
    head            TEXT NOT NULL,
    base            TEXT,
    additions       INTEGER,
    deletions       INTEGER,
    reviews         INTEGER NOT NULL DEFAULT 0,
    reviewed_at     TEXT,
    review_url      TEXT,
    new_commits     INTEGER NOT NULL DEFAULT 0 CHECK (new_commits IN (0, 1)), -- pushed after the last review
    opened_at       TEXT,
    merged_at       TEXT,
    checked_at      TEXT NOT NULL
);
