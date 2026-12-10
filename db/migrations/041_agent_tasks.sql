-- Agent tasks: work the hub's agents propose, the admin approves, and an agent claims, reports on and finishes.
-- agent_tasks holds the current state of one task; agent_task_log gets one row for every change (status after the change).
-- "stale" (claimed for more than 3 days) is computed in the service, never stored.
CREATE TABLE agent_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
    brief TEXT CHECK (brief IS NULL OR length(brief) <= 4000),
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    machine_id INTEGER REFERENCES machines(id) ON DELETE SET NULL,
    assignee TEXT,
    status TEXT NOT NULL CHECK (status IN ('proposed', 'open', 'claimed', 'blocked', 'done', 'cancelled')),
    claimed_by TEXT,
    claimed_at TEXT,
    result_branch TEXT,
    result_commit TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX agent_tasks_status ON agent_tasks(status);
CREATE INDEX agent_tasks_project ON agent_tasks(project_id);
CREATE INDEX agent_tasks_machine ON agent_tasks(machine_id);
CREATE INDEX agent_tasks_assignee ON agent_tasks(assignee);

CREATE TABLE agent_task_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    status TEXT NOT NULL,
    text TEXT CHECK (text IS NULL OR length(text) <= 2000)
);
CREATE INDEX agent_task_log_task ON agent_task_log(task_id, id);
