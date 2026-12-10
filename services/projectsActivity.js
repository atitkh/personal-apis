'use strict';
// One time-ordered feed of everything that happened to a project: edits to the project record (revisions), its log, the
// commits the hub already holds for its Gitea repos (the cache in project_repo_activity, no network call) and the agent
// tasks filed for it (status changes only: title, status and actor; never a brief or a note). Read only. Each source fails
// on its own and leaves a warning, so the others still show.
const projects = require('./projects');

const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 200;
const LOG_CLIP = 500;
const TITLE_CLIP = 80;
const COMMIT_CLIP = 300;
const KINDS = ['record', 'log', 'commit', 'task'];

const clip = (s, max) => {
    const t = String(s == null ? '' : s);
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const firstLine = (m) => clip(String(m == null ? '' : m).split('\n')[0].trim(), COMMIT_CLIP);

function recordEntries(db, row, n) {
    return projects.history(db, row.slug).slice(0, n).map((r) => ({
        kind: 'record', at: r.at, actor: r.actor, text: r.note || `Record changed (${r.source || 'edit'})`, rev: r.rev, current: r.current,
    }));
}

function logEntries(db, row, n) {
    return projects.logList(db, row.slug, { limit: n }).entries.map((e) => ({
        kind: 'log', at: e.at, actor: e.actor, text: clip(e.text, LOG_CLIP), type: e.type, entry_id: e.id,
    }));
}

// Commits from the stored Gitea cache only: the newest recent_commits of each repo the project lists.
function commitEntries(db, row, n) {
    const rows = db.prepare('SELECT repo_full_name, recent_commits FROM project_repo_activity WHERE project_id = ?').all(row.id);
    const out = [];
    for (const r of rows) {
        let commits = [];
        try { commits = JSON.parse(r.recent_commits) || []; } catch (e) { commits = []; }
        for (const c of Array.isArray(commits) ? commits : []) {
            if (!c || !c.sha) continue;
            out.push({
                kind: 'commit', at: c.at || null, actor: c.author || 'unknown', text: firstLine(c.message),
                sha: c.sha, short: String(c.sha).slice(0, 7), repo: r.repo_full_name,
            });
        }
    }
    out.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
    return out.slice(0, n);
}

// Status changes of the agent tasks filed for this project: the task title (clipped) and the status after the change.
function taskEntries(db, row, n) {
    return db.prepare(`SELECT l.at, l.actor, l.status, t.id AS task_id, t.title
        FROM agent_task_log l JOIN agent_tasks t ON t.id = l.task_id
        WHERE t.project_id = ? ORDER BY l.at DESC, l.id DESC LIMIT ?`).all(row.id, n).map((t) => ({
        kind: 'task', at: t.at, actor: t.actor, text: clip(t.title, TITLE_CLIP), status: t.status, task_id: t.task_id,
    }));
}

const SOURCES = [
    { kind: 'record', label: 'Record versions', run: recordEntries },
    { kind: 'log', label: 'Project log', run: logEntries },
    { kind: 'commit', label: 'Gitea commits', run: commitEntries },
    { kind: 'task', label: 'Agent tasks', run: taskEntries },
];

// `since` (an ISO time, optional): only entries after it. Entries are the same as the full feed; this is a filter, not a new source.
function sinceTime(since) {
    if (since == null || since === '') return null;
    const t = Date.parse(String(since));
    if (!Number.isFinite(t)) { const e = new Error('since must be an ISO time, for example 2026-12-10T08:00:00Z'); e.code = 'bad_since'; e.status = 400; throw e; }
    return t;
}

function feed(db, ref, { limit, since } = {}) {
    const row = projects.need(db, ref);
    const n = Math.min(Math.max(parseInt(limit, 10) || LIMIT_DEFAULT, 1), LIMIT_MAX);
    const cut = sinceTime(since);
    const out = [];
    const warnings = [];
    for (const src of SOURCES) {
        try { out.push(...src.run(db, row, cut == null ? n : LIMIT_MAX)); } catch (e) { warnings.push(`${src.label} is unavailable: ${e.message}`); }
    }
    out.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
    if (cut != null) {
        const kept = out.filter((e) => (Date.parse(e.at) || 0) > cut);
        out.length = 0;
        out.push(...kept);
    }
    const counts = Object.fromEntries(KINDS.map((k) => [k, out.filter((e) => e.kind === k).length]));
    return { slug: row.slug, entries: out.slice(0, n), counts, ...(warnings.length ? { warnings } : {}) };
}

module.exports = { feed, LIMIT_DEFAULT, LIMIT_MAX };
