// Approving a waiting task from a live screen: the only thing a screen can change, and only when its switch in Settings is on.
//   WHAT WAS READ  the approval names the text that was on the screen (rev): the task and the handoff an earlier agent left, which the next
//                  agent is given first. When either changed since, it is refused.
//   PIN            optional, per screen. PIN_TRIES wrong ones in a row lock approving on that screen until it is unlocked in Settings.
//   RECORD         the approval is the admin's; the audit row says which screen it came from. A PIN is never written anywhere.
const crypto = require('crypto');
const agentTasks = require('./agentTasks');
const audit = require('./audit');
const screens = require('./liveScreens');
const { HubError } = require('./errors');

const refuse = (status, code, message, extra) => Object.assign(new HubError(status, code, message), { extra });
const revOf = (t) => crypto.createHash('sha256').update(JSON.stringify([t.id, t.title, t.brief, t.project_id, t.machine_id, t.assignee, t.handoff])).digest('hex').slice(0, 24);

function needApprove(screen) {
    if (!screen.approve) throw refuse(403, 'view_only', 'This screen can only look.');
}

function load(db, id) {
    const t = /^\d{1,9}$/.test(String(id)) && db.prepare(`SELECT t.*, p.title AS project, m.name AS machine FROM agent_tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN machines m ON m.id = t.machine_id WHERE t.id = ? AND t.status IN ('proposed', 'blocked')`).get(Number(id));
    if (!t) throw refuse(404, 'gone', 'This task does not wait any more.');
    return { ...t, handoff: agentTasks.get(db, t.id).handoff };
}

// The whole text of a waiting task, for reading it before approving
function read(db, screen, id) {
    needApprove(screen);
    const t = load(db, id);
    const by = t.status === 'blocked' ? t.claimed_by : t.created_by;
    const reason = t.status === 'blocked' ? db.prepare(`SELECT text FROM agent_task_log WHERE task_id = ? AND status = 'blocked' AND text IS NOT NULL ORDER BY id DESC LIMIT 1`).get(t.id) : null;
    return {
        id: t.id, kind: t.status, title: t.title, brief: t.brief, project: t.project, machine: t.machine, reason: reason ? reason.text : null,
        handoff: t.handoff && { ...t.handoff, by: screens.agentsFor(db, [t.handoff.by]).get(t.handoff.by).name },
        by: !by ? null : by === 'admin' ? 'You' : screens.agentsFor(db, [by]).get(by).name, at: Date.parse(t.updated_at), rev: revOf(t),
    };
}

function approve(db, screen, id, { rev, pin } = {}, ip) {
    needApprove(screen);
    // Counted outside the approval, so that a wrong PIN stays counted
    if (screen.pin) {
        const { ok, left } = screens.tryPin(db, screen.id, pin);
        if (!ok && left === 0) {
            if (!screen.locked) audit.record(db, 'admin', 'live_screen_locked', { id: screen.id, name: screen.name }, ip);
            throw refuse(423, 'locked', 'Too many wrong tries. Unlock this screen in the hub: Settings, Live screens.');
        }
        if (!ok) throw refuse(403, 'wrong_pin', 'That is not the PIN.', { left });
    }
    return db.transaction(() => {
        const t = load(db, id);
        if (t.status !== 'proposed') throw refuse(409, 'blocked', 'This task waits for an answer, not for approval.');
        if (typeof rev !== 'string' || rev !== revOf(t)) throw refuse(409, 'changed', 'The task was changed. Read it again.');
        const done = agentTasks.approve(db, t.id, { name: 'admin', admin: true });
        audit.record(db, 'admin', 'agent_task_approved', { id: done.id, status: done.status, screen: screen.name }, ip);
        return { status: 'approved', id: done.id };
    })();
}

module.exports = { read, approve };
