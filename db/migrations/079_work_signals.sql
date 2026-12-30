-- The work signals, kept (services/signalStore.js): what kind of work an agent did, when and in which project. All times are UTC ms.
-- A folder is only ever one inside a known project; when the project is deleted, the folder goes too.
CREATE TABLE work_signals (
    id         INTEGER PRIMARY KEY,
    agent      TEXT NOT NULL,              -- the actor name of the activity log
    kind       TEXT NOT NULL,              -- services/signals.js KINDS
    project_id INTEGER REFERENCES projects (id) ON DELETE SET NULL,
    folder     TEXT,
    start_at   INTEGER NOT NULL,
    end_at     INTEGER,                    -- NULL while it is open. The same as start_at, with ms NULL: over, of unknown length
    ms         INTEGER,
    helper     INTEGER NOT NULL DEFAULT 0, -- 1: a helper of the agent did it
    ref        TEXT                        -- a hash that joins an end to its start after a restart; emptied after a day
);
CREATE INDEX idx_work_signals_start ON work_signals (start_at);
CREATE INDEX idx_work_signals_project ON work_signals (project_id, start_at);
CREATE INDEX idx_work_signals_ref ON work_signals (ref) WHERE ref IS NOT NULL;
CREATE TRIGGER work_signals_no_project AFTER UPDATE OF project_id ON work_signals WHEN NEW.project_id IS NULL AND NEW.folder IS NOT NULL
BEGIN UPDATE work_signals SET folder = NULL WHERE id = NEW.id; END;

-- The moments Atit wrote to an agent: when, never what. At most one a minute for each agent.
CREATE TABLE work_presence (
    id         INTEGER PRIMARY KEY,
    agent      TEXT NOT NULL,
    project_id INTEGER REFERENCES projects (id) ON DELETE SET NULL,
    at         INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_work_presence_minute ON work_presence (agent, at / 60000);
CREATE INDEX idx_work_presence_at ON work_presence (at);
CREATE INDEX idx_work_presence_project ON work_presence (project_id);
