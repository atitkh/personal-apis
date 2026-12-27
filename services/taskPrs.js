// The pull request behind an agent task. Nobody enters it: a task records its result branch when it is finished, and the branch is looked
// up in the Gitea repos of the task's project (read only, the same token as the project activity).
//   WATCHED    open pull requests, and tasks finished lately that have none yet. A merged one is never asked about again.
//   TEXT       titles come from Gitea and are data. Links are built from the project's own repo address, not from the answer.
const gitea = require('./adapters/gitea');
const settings = require('./settings');

const TICK_MS = 2 * 60 * 1000;
const NEW_MS = 3 * 86400000; // a finished task without a pull request is looked for this long on every round
const OLD_MS = 30 * 86400000; // and this long by the slower rounds
const FULL_EVERY = 30; // every so many rounds, and at the start
const ONE_MS = 15000; // opening a task asks again at most this often
const DEFAULTS = new Set(['main', 'master', 'HEAD']);

const json = (v) => { try { return JSON.parse(v) || []; } catch (e) { return []; } };
const clip = (s, n) => (typeof s === 'string' ? s.slice(0, n) : null);
const time = (v) => { const ms = Date.parse(v || ''); return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null; };
const webUrl = (v) => (typeof v === 'string' && /^https?:\/\/[^\s"'<>]+$/.test(v) ? v.replace(/\.git$/, '').replace(/\/+$/, '') : null);

const shape = (r) => r && ({
    repo: r.repo, number: r.number, url: r.url, title: r.title, state: r.state, head: r.head, base: r.base, additions: r.additions, deletions: r.deletions,
    reviews: r.reviews, reviewed_at: r.reviewed_at, review_url: r.review_url, new_commits: r.new_commits === 1, opened_at: r.opened_at, merged_at: r.merged_at, checked_at: r.checked_at,
});
const of = (db, taskId) => shape(db.prepare('SELECT * FROM task_prs WHERE task_id = ?').get(taskId)) || null;
function attach(db, tasks) {
    const byTask = new Map(db.prepare('SELECT * FROM task_prs').all().map((r) => [r.task_id, shape(r)]));
    return tasks.map((t) => ({ ...t, pr: byTask.get(t.id) || null }));
}

// What to look for, by repo
function wanted(db, { ids, since }) {
    const rows = db.prepare(`SELECT t.id, t.result_branch, t.created_at, t.updated_at, p.repos, x.state, x.head, x.number, x.repo AS found
        FROM agent_tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN task_prs x ON x.task_id = t.id WHERE t.status != 'cancelled'`).all();
    const repos = new Map();
    for (const t of rows) {
        const branch = t.result_branch;
        const same = t.head === branch; // a task finished again on another branch is looked up afresh
        if (!branch || DEFAULTS.has(branch) || (same && t.state === 'merged')) continue;
        if (ids ? !ids.includes(t.id) : t.state !== 'open' && t.updated_at < since) continue;
        for (const r of json(t.repos)) {
            if (!r || r.host !== 'gitea' || !r.owner || !r.name) continue;
            const full = `${r.owner}/${r.name}`;
            if (same && t.found && t.found !== full) continue;
            const entry = repos.get(full) || { owner: r.owner, name: r.name, web: webUrl(r.url), tasks: [] };
            entry.tasks.push({ id: t.id, branch, number: same && t.state === 'open' ? t.number : null, after: Date.parse(t.created_at) - 86400000 });
            repos.set(full, entry);
        }
    }
    return repos;
}

function save(db, taskId, full, web, p, reviews, now) {
    const last = reviews.filter((r) => r && r.submitted_at && r.state !== 'PENDING' && r.state !== 'REQUEST_REVIEW').sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at));
    const newest = last[last.length - 1];
    const anchor = newest && /#[A-Za-z0-9_-]+$/.exec(newest.html_url || '');
    const url = web ? `${web}/pulls/${p.number}` : null;
    db.prepare(`INSERT INTO task_prs (task_id, repo, number, url, title, state, head, base, additions, deletions, reviews, reviewed_at, review_url, new_commits, opened_at, merged_at, checked_at)
        VALUES (@task_id, @repo, @number, @url, @title, @state, @head, @base, @additions, @deletions, @reviews, @reviewed_at, @review_url, @new_commits, @opened_at, @merged_at, @checked_at)
        ON CONFLICT (task_id) DO UPDATE SET repo = @repo, number = @number, url = @url, title = @title, state = @state, head = @head, base = @base, additions = @additions, deletions = @deletions,
        reviews = @reviews, reviewed_at = @reviewed_at, review_url = @review_url, new_commits = @new_commits, opened_at = @opened_at, merged_at = @merged_at, checked_at = @checked_at`).run({
        task_id: taskId, repo: full, number: p.number, url, title: clip(p.title, 200), state: p.merged ? 'merged' : p.state === 'open' ? 'open' : 'closed',
        head: clip(p.branch, 200), base: clip(p.base && p.base.ref, 200), additions: Number.isInteger(p.additions) ? p.additions : null, deletions: Number.isInteger(p.deletions) ? p.deletions : null,
        reviews: last.length, reviewed_at: newest ? time(newest.submitted_at) : null, review_url: url && newest ? `${url}${anchor ? anchor[0] : ''}` : null,
        new_commits: +Boolean(newest && newest.stale === true), opened_at: time(p.created_at), merged_at: p.merged ? time(p.merged_at) : null, checked_at: now.toISOString(),
    });
}

async function sync(db, { ids, full = false, now = new Date(), ...io } = {}) {
    const opts = { baseUrl: settings.get(db, 'gitea_base_url'), ...io };
    if (!gitea.configured(opts.env) || !opts.baseUrl) return { found: 0 };
    let found = 0;
    for (const [fullName, repo] of wanted(db, { ids, since: new Date(now.getTime() - (full ? OLD_MS : NEW_MS)).toISOString() })) {
        // A pull request already known is asked for by its number; the list is only for finding new ones
        const search = repo.tasks.some((t) => !t.number);
        const list = search ? await gitea.listPulls(repo.owner, repo.name, opts) : { ok: true, pulls: [] };
        const read = new Map(); // one pull request may serve several tasks
        for (const t of repo.tasks) {
            // A merged branch is gone, but the pull request still says its name in the label
            const mine = list.ok ? list.pulls.filter((p) => (p.head?.label === t.branch || p.head?.ref === t.branch) && Date.parse(p.created_at) >= t.after) : [];
            const hit = t.number ? { number: t.number } : mine.sort((a, b) => b.number - a.number)[0];
            if (!hit) continue;
            if (!read.has(hit.number)) read.set(hit.number, await gitea.fetchPull(repo.owner, repo.name, hit.number, opts));
            const more = read.get(hit.number);
            if (!more.ok) continue;
            // The task may have been removed meanwhile
            if (!db.prepare('SELECT 1 FROM agent_tasks WHERE id = ?').get(t.id)) continue;
            save(db, t.id, fullName, repo.web, { ...hit, ...more.pull, branch: t.branch }, more.reviews, now);
            found += 1;
        }
    }
    return { found };
}

const asked = new Map();
// For one task that is being looked at
async function refresh(db, taskId, io = {}) {
    const last = asked.get(taskId) || 0;
    if (Date.now() - last < ONE_MS) return;
    asked.set(taskId, Date.now());
    try { await sync(db, { ...io, ids: [taskId] }); } catch (e) { console.error('pull request check failed:', e.message); }
}

function start(getDb) {
    let round = 0;
    let busy = false;
    const run = async () => {
        if (busy) return;
        busy = true;
        try { await sync(getDb(), { full: round % FULL_EVERY === 0 }); } catch (e) { console.error('pull request check failed:', e.message); }
        round += 1;
        busy = false;
    };
    setTimeout(run, 5000).unref();
    setInterval(run, TICK_MS).unref();
}

module.exports = { of, attach, sync, refresh, start };
