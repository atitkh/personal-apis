// Agent tasks: work the hub's agents propose and the admin approves; an agent claims one, reports on it and finishes it.
//
// MODEL (migration 041)
//   agent_tasks       one row per task (title, brief, project, machine, assignee, status, claim, result, created/updated).
//   agent_task_log    one row per change (who, when, the status after the change, an optional note).
//   stale             computed, never stored: claimed and not updated for 3 days.
//
// STATUS: proposed -> open -> claimed -> done | blocked; blocked -> claimed (the claimer resumes) or open (released).
//   cancelled from any state that is not done. An agent creates a task as proposed; only the admin moves it to open.
//   The admin creates a task as open.
//
// CALLER: every function takes { name, admin }. An agent may set title, brief, project and machine on its own proposal;
//   only the admin may set an assignee. Only the claimer (or the admin) may note, block, finish or release.
//   A claim is one UPDATE with a WHERE: open, and assignee null or equal to the caller.
const { HubError } = require('./errors');
const taskPrs = require('./taskPrs');

const STATUSES = ['proposed', 'open', 'claimed', 'blocked', 'done', 'cancelled'];
const STALE_MS = 3 * 24 * 60 * 60 * 1000;
const LIST_MAX = 200;
const TITLE_MAX = 160;
const BRIEF_MAX = 4000;
const TEXT_MAX = 2000;
const REF_MAX = 200;

class AgentTaskError extends HubError {}

const bad = (code, message) => new AgentTaskError(400, code, message);
const forbidden = (code, message) => new AgentTaskError(403, code, message);
const conflict = (code, message) => new AgentTaskError(409, code, message);
const notFound = (id) => new AgentTaskError(404, 'not_found', `No agent task ${id}.`);

const stamp = (now) => (now ? new Date(now) : new Date()).toISOString();
const isInt = (v) => Number.isInteger(v) && v > 0;

function needCaller(caller) {
    if (!caller || typeof caller.name !== 'string' || !caller.name.trim()) throw forbidden('no_caller', 'A caller name is required.');
    return { name: caller.name.trim(), admin: caller.admin === true };
}

function cleanText(v, { name, max, required = false }) {
    if (v == null || String(v).trim() === '') {
        if (required) throw bad('note_required', `${name} is required.`);
        return null;
    }
    const s = String(v).trim();
    if (s.length > max) throw bad('too_long', `${name} must be at most ${max} characters.`);
    return s;
}

function cleanRef(v, name) {
    if (v == null || String(v).trim() === '') return null;
    return cleanText(v, { name, max: REF_MAX });
}

function refExists(db, table, id, name) {
    if (id == null) return null;
    if (!isInt(id) || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw bad(`bad_${name}`, `${name} must name an existing ${table.replace('_', ' ')}.`);
    return id;
}

function addLog(db, taskId, at, actor, status, text) {
    db.prepare('INSERT INTO agent_task_log (task_id, at, actor, status, text) VALUES (?, ?, ?, ?, ?)').run(taskId, at, actor, status, text);
}

function load(db, id) {
    if (!isInt(id)) throw notFound(id);
    const row = db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id);
    if (!row) throw notFound(id);
    return row;
}

const isStale = (row, now) => row.status === 'claimed' && row.updated_at < new Date(now.getTime() - STALE_MS).toISOString();
const shape = (row, now) => ({ ...row, stale: isStale(row, now) });

// Permission to change a claimed task: the claimer or the admin.
function needClaimer(row, caller) {
    if (!caller.admin && row.claimed_by !== caller.name) throw forbidden('not_claimer', 'Only the claimer or the admin can change this task.');
}

// Moves a task from one of the allowed states to `to` in one UPDATE; the WHERE keeps a concurrent change from slipping in.
function move(db, id, caller, { from, to, at, text, extra = {} }) {
    return db.transaction(() => {
        const row = load(db, id);
        if (!from.includes(row.status)) throw conflict('bad_state', `A task that is ${row.status} cannot become ${to}.`);
        const sets = ['status = ?', 'updated_at = ?'];
        const vals = [to, at];
        for (const [k, v] of Object.entries(extra)) { sets.push(`${k} = ?`); vals.push(v); }
        const r = db.prepare(`UPDATE agent_tasks SET ${sets.join(', ')} WHERE id = ? AND status = ?`).run(...vals, id, row.status);
        if (r.changes !== 1) throw conflict('bad_state', 'The task changed while it was being updated; read it again.');
        addLog(db, id, at, caller.name, to, text);
        return row;
    })();
}

// Create a task. An agent's task is a proposal (proposed); the admin's is open. Only the admin may set an assignee.
function create(db, input = {}, caller, { now } = {}) {
    const c = needCaller(caller);
    const title = cleanText(input.title, { name: 'title', max: TITLE_MAX, required: true });
    const brief = cleanText(input.brief, { name: 'brief', max: BRIEF_MAX });
    const projectId = refExists(db, 'projects', input.project_id ?? null, 'project_id');
    const machineId = refExists(db, 'machines', input.machine_id ?? null, 'machine_id');
    let assignee = null;
    if (input.assignee != null && input.assignee !== '') {
        if (!c.admin) throw forbidden('not_admin', 'Only the admin can set an assignee.');
        assignee = cleanText(input.assignee, { name: 'assignee', max: 60 });
    }
    const at = stamp(now);
    const status = c.admin ? 'open' : 'proposed';
    return db.transaction(() => {
        const r = db.prepare(`INSERT INTO agent_tasks (title, brief, project_id, machine_id, assignee, status, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(title, brief, projectId, machineId, assignee, status, c.name, at, at);
        addLog(db, r.lastInsertRowid, at, c.name, status, null);
        return get(db, Number(r.lastInsertRowid), { now });
    })();
}

// One task with its log, oldest first.
function get(db, id, { now } = {}) {
    const row = load(db, id);
    const log = db.prepare('SELECT id, at, actor, status, text FROM agent_task_log WHERE task_id = ? ORDER BY id').all(id);
    return { ...shape(row, now ? new Date(now) : new Date()), log, handoff: latestHandoff(log), pr: taskPrs.of(db, row.id) };
}

// A handoff: what an agent leaves when it stops (done, left, branch, watch out for). Stored as a note whose text starts with HANDOFF_HEAD,
// so it needs no new column. get() returns the newest one as `handoff`, and claim() returns it, so the next agent sees it first.
const HANDOFF_HEAD = 'Handoff';
const HANDOFF_FIELDS = [['done', 'Done'], ['left', 'Left'], ['branch', 'Branch'], ['watch', 'Watch out']];
function parseHandoff(text) {
    if (typeof text !== 'string' || !text.startsWith(`${HANDOFF_HEAD}\n`)) return null;
    const out = {};
    for (const [key, label] of HANDOFF_FIELDS) {
        const m = new RegExp(`^${label}: (.*)$`, 'm').exec(text);
        if (m) out[key] = m[1];
    }
    return out;
}
function latestHandoff(log) {
    for (let i = log.length - 1; i >= 0; i--) {
        const h = parseHandoff(log[i].text);
        if (h) return { ...h, at: log[i].at, by: log[i].actor };
    }
    return null;
}

// Tasks, newest first. Filters: status, project_id, machine_id, assignee, stale (true = only stale claims).
function list(db, filter = {}, { now } = {}) {
    const where = [];
    const vals = [];
    if (filter.status != null) {
        if (!STATUSES.includes(filter.status)) throw bad('bad_status', `status must be one of ${STATUSES.join(', ')}.`);
        where.push('status = ?'); vals.push(filter.status);
    }
    if (filter.project_id != null) { where.push('project_id = ?'); vals.push(Number(filter.project_id)); }
    if (filter.machine_id != null) { where.push('machine_id = ?'); vals.push(Number(filter.machine_id)); }
    if (filter.assignee != null) { where.push('assignee = ?'); vals.push(String(filter.assignee)); }
    const clock = now ? new Date(now) : new Date();
    if (filter.stale === true) {
        where.push("status = 'claimed' AND updated_at < ?");
        vals.push(new Date(clock.getTime() - STALE_MS).toISOString());
    }
    // Finished, and its pull request still waits to be merged
    if (filter.to_merge === true) where.push("status = 'done' AND EXISTS (SELECT 1 FROM task_prs x WHERE x.task_id = agent_tasks.id AND x.state = 'open')");
    const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), LIST_MAX);
    const sql = `SELECT * FROM agent_tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
    return taskPrs.attach(db, db.prepare(sql).all(...vals, limit).map((row) => shape(row, clock)));
}

// Admin: a proposal becomes open.
function approve(db, id, caller, { now } = {}) {
    const c = needCaller(caller);
    if (!c.admin) throw forbidden('not_admin', 'Only the admin can approve a proposal.');
    move(db, id, c, { from: ['proposed'], to: 'open', at: stamp(now), text: null });
    return get(db, id, { now });
}

// Revise a task's title, brief, project or machine instead of filing a duplicate. A field left out stays as it is; null clears
// brief, project or machine. By status:
//   proposed          anyone may edit; it stays proposed.
//   open              anyone may edit, and an agent's edit puts it back to proposed so the owner approves the new scope
//                     (the admin's edit keeps it open).
//   claimed, blocked  only the claimer (or the admin); the status stays.
//   done, cancelled   refused.
// The log records who, which fields, why, and whether it went back to proposed. Returns the task plus `reverted_to_proposed`.
function edit(db, id, input = {}, caller, { now } = {}) {
    const c = needCaller(caller);
    const has = (k) => input[k] !== undefined;
    if (!['title', 'brief', 'project_id', 'machine_id'].some(has)) throw bad('nothing_to_edit', 'Send at least one of title, brief, project or machine.');
    const why = cleanText(input.note, { name: 'note', max: 500 });
    return db.transaction(() => {
        const row = load(db, id);
        if (row.status === 'done' || row.status === 'cancelled') throw conflict('bad_state', `A task that is ${row.status} cannot be edited.`);
        if (row.status === 'claimed' || row.status === 'blocked') needClaimer(row, c);
        const next = {
            title: has('title') ? cleanText(input.title, { name: 'title', max: TITLE_MAX, required: true }) : row.title,
            brief: has('brief') ? cleanText(input.brief, { name: 'brief', max: BRIEF_MAX }) : row.brief,
            project_id: has('project_id') ? refExists(db, 'projects', input.project_id ?? null, 'project_id') : row.project_id,
            machine_id: has('machine_id') ? refExists(db, 'machines', input.machine_id ?? null, 'machine_id') : row.machine_id,
        };
        const fields = ['title', 'brief', 'project_id', 'machine_id'].filter((k) => next[k] !== row[k]);
        if (!fields.length) throw bad('nothing_changed', 'Nothing differs from what is stored.');
        const revert = row.status === 'open' && !c.admin;
        const to = revert ? 'proposed' : row.status;
        const at = stamp(now);
        const r = db.prepare('UPDATE agent_tasks SET title = ?, brief = ?, project_id = ?, machine_id = ?, status = ?, updated_at = ? WHERE id = ? AND status = ?')
            .run(next.title, next.brief, next.project_id, next.machine_id, to, at, id, row.status);
        if (r.changes !== 1) throw conflict('bad_state', 'The task changed while it was being edited; read it again.');
        const names = fields.map((k) => k.replace(/_id$/, ''));
        addLog(db, id, at, c.name, to, `Edited: ${names.join(', ')}${why ? ` (${why})` : ''}${revert ? '. Back to proposed: it needs approval again.' : ''}`);
        return { ...get(db, id, { now }), edited: names, reverted_to_proposed: revert };
    })();
}

// Claim an open task (or resume a blocked one as its claimer). One conditional UPDATE does the claim.
function claim(db, id, caller, { now } = {}) {
    const c = needCaller(caller);
    const at = stamp(now);
    return db.transaction(() => {
        const r = db.prepare(`UPDATE agent_tasks SET status = 'claimed', claimed_by = ?, claimed_at = ?, updated_at = ?
            WHERE id = ? AND status = 'open' AND (assignee IS NULL OR assignee = ?)`).run(c.name, at, at, id, c.name);
        if (r.changes === 1) {
            addLog(db, id, at, c.name, 'claimed', null);
        } else {
            const row = load(db, id);
            if (row.status === 'blocked' && row.claimed_by === c.name) {
                db.prepare("UPDATE agent_tasks SET status = 'claimed', updated_at = ? WHERE id = ? AND status = 'blocked' AND claimed_by = ?")
                    .run(at, id, c.name);
                addLog(db, id, at, c.name, 'claimed', null);
            } else if (row.status === 'done' && taskPrs.of(db, id)?.state === 'open') {
                if (row.assignee != null && row.assignee !== c.name) throw forbidden('not_assignee', 'This task is assigned to someone else.');
                // Its pull request is still open, so there can be a review to answer. The task was approved already.
                db.prepare("UPDATE agent_tasks SET status = 'claimed', claimed_by = ?, claimed_at = ?, updated_at = ? WHERE id = ? AND status = 'done'").run(c.name, at, at, id);
                addLog(db, id, at, c.name, 'claimed', 'Back on it while the pull request is open.');
            } else if (row.status !== 'open') {
                throw conflict('not_claimable', `A task that is ${row.status} cannot be claimed.`);
            } else {
                throw forbidden('not_assignee', 'This task is assigned to someone else.');
            }
        }
        return get(db, id, { now });
    })();
}

// A note on a task the caller claimed (or any note, for the admin). Does not change the status; it counts as activity.
function addNote(db, id, text, caller, { now } = {}) {
    const c = needCaller(caller);
    const note = cleanText(text, { name: 'text', max: TEXT_MAX, required: true });
    return db.transaction(() => {
        const row = load(db, id);
        if (row.status === 'done' || row.status === 'cancelled') throw conflict('bad_state', `A task that is ${row.status} takes no notes.`);
        needClaimer(row, c);
        const at = stamp(now);
        db.prepare('UPDATE agent_tasks SET updated_at = ? WHERE id = ?').run(at, id);
        addLog(db, id, at, c.name, row.status, note);
        return get(db, id, { now });
    })();
}

// Claimed -> blocked. A note says what blocks the task.
// The claimer's handoff. Allowed while the task is claimed or blocked. Any field may be left out; at least one is needed.
function handoff(db, id, fields = {}, caller, { now, release: free = false } = {}) {
    const c = needCaller(caller);
    const parts = [];
    for (const [key, label] of HANDOFF_FIELDS) {
        const v = fields[key];
        if (v == null || v === '') continue;
        const t = cleanText(v, { name: key, max: 500 });
        if (t) parts.push(`${label}: ${t.replace(/\s*\n\s*/g, ' ')}`);
    }
    if (!parts.length) throw bad('bad_request', 'A handoff needs at least one of done, left, branch or watch.');
    const text = `${HANDOFF_HEAD}\n${parts.join('\n')}`;
    return db.transaction(() => {
        const row = load(db, id);
        if (row.status !== 'claimed' && row.status !== 'blocked') throw conflict('bad_state', `A task that is ${row.status} takes no handoff.`);
        needClaimer(row, c);
        const at = stamp(now);
        db.prepare('UPDATE agent_tasks SET updated_at = ? WHERE id = ?').run(at, id);
        addLog(db, id, at, c.name, row.status, text);
        // Handing off means stopping: free the task so the next agent can claim it.
        if (free) move(db, id, c, { from: ['claimed', 'blocked'], to: 'open', at, text: null, extra: { claimed_by: null, claimed_at: null } });
        return get(db, id, { now });
    })();
}

function block(db, id, text, caller, { now } = {}) {
    const c = needCaller(caller);
    const note = cleanText(text, { name: 'text', max: TEXT_MAX, required: true });
    db.transaction(() => {
        needClaimer(load(db, id), c);
        move(db, id, c, { from: ['claimed'], to: 'blocked', at: stamp(now), text: note });
    })();
    return get(db, id, { now });
}

// Claimed -> done. A note is required; the result branch and commit are optional.
function done(db, id, { text, result_branch, result_commit } = {}, caller, { now } = {}) {
    const c = needCaller(caller);
    const note = cleanText(text, { name: 'text', max: TEXT_MAX, required: true });
    // Only what is given: finishing again after a review keeps the branch
    const extra = Object.fromEntries(Object.entries({ result_branch: cleanRef(result_branch, 'result_branch'), result_commit: cleanRef(result_commit, 'result_commit') }).filter(([, v]) => v != null));
    db.transaction(() => {
        const row = load(db, id);
        needClaimer(row, c);
        move(db, id, c, { from: ['claimed'], to: 'done', at: stamp(now), text: note, extra });
        // Finished on another branch: the old pull request is no longer this task's
        if (extra.result_branch && extra.result_branch !== row.result_branch) db.prepare('DELETE FROM task_prs WHERE task_id = ?').run(id);
    })();
    return get(db, id, { now });
}

// Claimed or blocked -> open again, with no claimer. The note is optional.
function release(db, id, text, caller, { now } = {}) {
    const c = needCaller(caller);
    const note = cleanText(text, { name: 'text', max: TEXT_MAX });
    db.transaction(() => {
        needClaimer(load(db, id), c);
        move(db, id, c, { from: ['claimed', 'blocked'], to: 'open', at: stamp(now), text: note, extra: { claimed_by: null, claimed_at: null } });
    })();
    return get(db, id, { now });
}

// Admin: any task that is not done or cancelled becomes cancelled.
function cancel(db, id, text, caller, { now } = {}) {
    const c = needCaller(caller);
    if (!c.admin) throw forbidden('not_admin', 'Only the admin can cancel a task.');
    const note = cleanText(text, { name: 'text', max: TEXT_MAX });
    move(db, id, c, { from: ['proposed', 'open', 'claimed', 'blocked'], to: 'cancelled', at: stamp(now), text: note });
    return get(db, id, { now });
}

// Counts for the hub overview: tasks not yet done or cancelled.
function stats(db) {
    const n = db.prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE status IN ('proposed', 'open', 'claimed', 'blocked')").get().n;
    return { records: n, label: n === 1 ? 'open task' : 'open tasks' };
}

module.exports = {
    AgentTaskError, stats, STATUSES, STALE_MS,
    create, get, list, approve, edit, claim, addNote, handoff, block, done, release, cancel, parseHandoff,
};
