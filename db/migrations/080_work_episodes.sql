-- Which lifelog episode a block of work was filed as (services/workLifelog.js). The key is the project's slug and the minute the block began.
-- The row stays when the episode is deleted, with the times it had (UTC ms): what Atit removed is not filed again.
CREATE TABLE work_episodes (
    key        TEXT PRIMARY KEY,
    episode_id INTEGER NOT NULL,
    project    TEXT NOT NULL,
    start_at   INTEGER NOT NULL,
    end_at     INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_work_episodes_start ON work_episodes (start_at);
