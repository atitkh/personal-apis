const agentTasks = require('../../../services/agentTasks');
const taskPrs = require('../../../services/taskPrs');
const { adminHandler } = require('../../lib/handle');
const { adminChanged } = require('../../lib/changed');

module.exports = (api) => {
    // ---- agent tasks: the dashboard's API. Works while the domain is switched off. The admin creates tasks as open,
    // approves proposals, releases claims and cancels. Changes are audited as `admin` with the task id and its status
    // only, never the title, brief or note text (agent task text is untrusted and stays out of the audit log). ----
    const handler = adminHandler(agentTasks.AgentTaskError, 'admin agent tasks error:', { extra: true });
    const auditDetail = (task) => ({ id: task.id, status: task.status });
    const changed = adminChanged(auditDetail);
    const ADMIN = { name: 'admin', admin: true };
    const taskId = (req) => Number(req.params.id);

    api.get('/agent-tasks', handler((req, res, conn) => {
        const { status, project_id: projectId, stale, limit } = req.query;
        const tasks = agentTasks.list(conn, {
            status,
            project_id: projectId,
            stale: stale === 'true' ? true : undefined,
            limit,
        });
        res.json({ tasks, total: tasks.length, statuses: agentTasks.STATUSES });
    }));

    api.post('/agent-tasks', handler((req, res, conn) => {
        const body = req.body || {};
        changed(req, res, conn, 'agent_task_created', agentTasks.create(conn, body, ADMIN), 201);
    }));

    api.get('/agent-tasks/:id', handler((req, res, conn) => {
        const task = agentTasks.get(conn, taskId(req));
        // Looking at a task asks Gitea again, for the next look; the answer does not wait
        if (task.pr ? task.pr.state === 'open' : task.result_branch) taskPrs.refresh(conn, task.id);
        res.json(task);
    }));

    api.post('/agent-tasks/:id/approve', handler((req, res, conn) => {
        changed(req, res, conn, 'agent_task_approved', agentTasks.approve(conn, taskId(req), ADMIN));
    }));

    api.post('/agent-tasks/:id/cancel', handler((req, res, conn) => {
        changed(req, res, conn, 'agent_task_cancelled', agentTasks.cancel(conn, taskId(req), (req.body || {}).text, ADMIN));
    }));

    api.post('/agent-tasks/:id/release', handler((req, res, conn) => {
        changed(req, res, conn, 'agent_task_released', agentTasks.release(conn, taskId(req), (req.body || {}).text, ADMIN));
    }));

    api.post('/agent-tasks/:id/note', handler((req, res, conn) => {
        changed(req, res, conn, 'agent_task_noted', agentTasks.addNote(conn, taskId(req), (req.body || {}).text, ADMIN));
    }));
};
