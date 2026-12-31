// Work Atit was part of as lifelog episodes, filed as derived ones. The setting lifelog_from_work turns it off.
// PART   of a stretch, the time with Atit (services/work.js, withAtit). What an agent goes on doing alone is not Atit's day.
// BLOCK  a session: parts of one project with pauses of at most JOIN_MS, whichever agents took part. Filed once it is over. One of less than
//        SHORTEST_MS is not filed, and after LONGEST_MS the next one begins. A part without length (one save) neither begins nor lengthens one.
// DONE   a task that an agent of the session finished in that project belongs to the session it was finished in, else to the last one before it, at
//        most AFTER_MS earlier. The detail has only their number: titles are for readers of agent tasks, so the tasks are links (during).
// Commits are not used: agents commit under Atit's name, so nothing stored tells the two apart.
const domains = require('./domains');
const { hubTz, todayIn } = require('./lib/tz');
const lifelog = require('./lifelog');
const links = require('./links');
const liveScreens = require('./liveScreens');
const settings = require('./settings');
const work = require('./work');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BACK_MS = 2 * DAY;
const EVERY_MS = 3 * MIN;
const JOIN_MS = 15 * MIN;
const SHORTEST_MS = 10 * MIN;
const LONGEST_MS = 5 * HOUR;
const AFTER_MS = HOUR;
const ACTOR = 'work';
const MARK = 'Auto: work (';  // then the key
const AUTO = 'Auto: ';        // how the nightly job starts the detail of its own
const iso = (ms) => new Date(ms).toISOString();
const words = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list.join(''));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function lasted(ms) {
    const min = Math.round(ms / MIN);
    const hours = Math.floor(min / 60);
    return [hours && plural(hours, 'hour'), min % 60 && plural(min % 60, 'minute')].filter(Boolean).join(' ');
}

// Gives every block the ids of its finished tasks. A task that was taken up again and finished once more counts where it was finished last.
function finish(db, all) {
    for (const b of all) b.tasks = [];
    if (!all.length) return all;
    const done = db.prepare(`SELECT t.id, l.actor, l.at, p.slug FROM agent_tasks t JOIN projects p ON p.id = t.project_id
        JOIN agent_task_log l ON l.id = (SELECT MAX(x.id) FROM agent_task_log x WHERE x.task_id = t.id AND x.status = 'done')
        WHERE t.status = 'done' AND l.at >= ? ORDER BY l.id`).all(iso(Math.min(...all.map((b) => b.start))));
    for (const t of done) {
        const at = Date.parse(t.at);
        const b = all.filter((x) => x.project.slug === t.slug && x.agents.includes(t.actor) && x.start <= at).pop(); // by their start
        if (b && at - b.end <= AFTER_MS) b.tasks.push(t.id);
    }
    return all;
}

// The blocks that begin from `from` up to `to`, by project: [{ project, start, end, ms, agents, tasks }]
function blocks(db, from, to) {
    const parts = new Map();
    // A day more on both sides: a block that began before `from` is not a new one, and one that goes on after `to` is whole
    const stretches = work.stretches(db, { from: from - DAY, to: to + DAY });
    const wrote = work.messages(db, Math.min(from, ...stretches.map((s) => s.start)), Math.max(to, ...stretches.map((s) => s.end)));
    for (const s of stretches) {
        if (!s.project) continue;
        const { slug } = s.project;
        if (!parts.has(slug)) parts.set(slug, []);
        for (const [start, end] of work.withAtit(wrote, { agent: s.agent, slug }, [[s.start, s.end]])) {
            if (end > start) parts.get(slug).push({ project: s.project, agent: s.agent, start, end });
        }
    }
    const all = [];
    for (const list of parts.values()) {
        let b = null;
        for (const p of list.sort((x, y) => x.start - y.start)) {
            let { start } = p;
            if (b && p.end > b.end && p.end - b.start > LONGEST_MS) { start = Math.max(start, b.end); b = null; }
            if (!b || start - b.end > JOIN_MS) all.push(b = { project: p.project, start, end: p.end, pairs: [], agents: new Set() });
            b.end = Math.max(b.end, p.end);
            b.pairs.push([start, p.end]);
            b.agents.add(p.agent);
        }
    }
    // The tasks before the range is cut: the block a task belongs to can lie outside
    return finish(db, all.map(({ pairs, agents, ...b }) => ({ ...b, ms: work.union(pairs), agents: [...agents] })).filter((b) => b.ms >= SHORTEST_MS))
        .filter((b) => b.start >= from && b.start < to);
}

// The nightly job has this project on that local day
const nightly = (db, slug, date) => db.prepare(`SELECT 1 FROM lifelog_episodes e, projects p
    WHERE p.slug = @slug AND e.local_date = @date AND e.kind = 'work' AND e.status = 'active' AND e.source = 'derived'
      AND substr(e.detail, 1, length(@auto)) = @auto AND substr(e.detail, 1, length(@mark)) != @mark
      AND (e.title IN ('Working on ' || p.title, 'Worked on ' || p.title) OR EXISTS (SELECT 1 FROM links l
        WHERE l.rel = 'during' AND l.to_domain = 'lifelog' AND l.to_id = CAST(e.id AS TEXT)
          AND ((l.from_domain = 'projects' AND l.from_id = p.slug) OR (l.from_domain = 'entities' AND l.from_id = CAST(p.entity_id AS TEXT)))))
    LIMIT 1`).get({ slug, date, auto: AUTO, mark: MARK }) !== undefined;

// What the lifelog should have for the blocks that begin in the range: [{ key, project, start, end, tasks, over, fields }]
function planFor(db, from, to, now = Date.now()) {
    const names = new Map(liveScreens.agents(db).map((a) => [a.key, a.name]));
    const seen = db.prepare(`SELECT s.agent, s.kind, COALESCE(SUM(s.ms), 0) AS ms, COUNT(*) AS n, SUM(s.end_at IS NULL) AS open
        FROM work_signals s JOIN projects p ON p.id = s.project_id
        WHERE p.slug = @slug AND s.start_at >= @start AND s.start_at <= @end GROUP BY s.agent, s.kind ORDER BY ms DESC, n DESC`);
    const plan = [];
    for (const { project, start, end, ms, agents, tasks } of blocks(db, from, to)) {
        const at = new Date(start);
        if (nightly(db, project.slug, todayIn(hubTz(db, at), at))) continue;
        const steps = seen.all({ slug: project.slug, start, end }).filter((s) => agents.includes(s.agent));
        const kinds = [...new Set(steps.map((s) => s.kind))].slice(0, 3);
        const key = `${project.slug} ${iso(start).slice(0, 16)}Z`;
        const who = words(agents.map((a) => names.get(a) || liveScreens.plain(a)).sort());
        plan.push({
            key, project: project.slug, start, end, tasks,
            over: now - end > JOIN_MS && !steps.some((s) => s.open), // a step in hand can still make it longer
            fields: {
                kind: 'work', title: `Worked on ${project.title} with ${who}`.slice(0, 120), start_at: iso(start), end_at: iso(end),
                detail: `${MARK}${key}). ${lasted(ms)}${kinds.length ? `, mostly ${words(kinds)}` : ''}.${tasks.length ? ` ${plural(tasks.length, 'task')} finished.` : ''}`, confidence: 0.8,
            },
        });
    }
    return plan;
}

// Somebody else has a revision on it: it is theirs now.
const touched = (db, id) => db.prepare('SELECT 1 FROM lifelog_episode_revisions WHERE episode_id = ? AND actor != ?').get(id, ACTOR) !== undefined;

// The links from the finished tasks to an episode, as this file made them, become these
function linkTasks(db, id, tasks) {
    const has = db.prepare(`SELECT id, CAST(from_id AS INTEGER) AS task FROM links
        WHERE from_domain = 'agent_tasks' AND to_domain = 'lifelog' AND to_id = ? AND rel = 'during' AND actor = ?`).all(String(id), ACTOR);
    for (const l of has) if (!tasks.includes(l.task)) links.remove(db, l.id);
    for (const t of tasks) {
        if (!has.some((l) => l.task === t)) links.add(db, { from: { domain: 'agent_tasks', id: t }, to: { domain: 'lifelog', id }, rel: 'during' }, ACTOR);
    }
}

// Files the blocks that begin in the range, only when the setting says so. Counts: { created, changed, cancelled, waiting }.
function write(db, from, to, now = Date.now()) {
    const out = { created: 0, changed: 0, cancelled: 0, waiting: 0 };
    if (settings.get(db, 'lifelog_from_work') !== 'write') return out;
    // Where the signals are already removed for their age, a missing block says nothing
    const days = settings.get(db, 'signals.keep_days');
    const since = days ? Math.max(from, now - days * DAY + 3 * HOUR) : from;
    const at = { now: new Date(now) };
    return db.transaction(() => {
        const plan = planFor(db, since, to, now);
        const filed = db.prepare('SELECT episode_id AS id FROM work_episodes WHERE key = ?');
        const there = db.prepare('SELECT status FROM lifelog_episodes WHERE id = ?');
        const beside = db.prepare('SELECT episode_id AS id, start_at FROM work_episodes WHERE project = @project AND start_at < @end AND end_at > @start');
        const his = (id) => !there.get(id) || touched(db, id); // deleted or edited
        // The same work in another entry: one of his, begun at another minute or reaching over several blocks, or one from before the range, which
        // is not worked out again here
        const taken = (r) => his(r.id) || (r.start_at < since && there.get(r.id).status === 'active');
        for (const { key, project, start, end, tasks, over, fields } of plan) {
            if (!over) { out.waiting += 1; continue; }
            const row = filed.get(key);
            if (row && his(row.id)) continue;
            const input = { ...fields, source: 'derived', status: 'active', note: 'work' };
            if (!row) {
                if (beside.all({ project, start, end }).some(taken)) continue;
                const made = lifelog.createEpisode(db, input, ACTOR, at);
                db.prepare('INSERT INTO work_episodes (key, episode_id, project, start_at, end_at) VALUES (?, ?, ?, ?, ?)').run(key, made.id, project, start, end);
                links.add(db, { from: { domain: 'projects', id: project }, to: { domain: 'lifelog', id: made.id }, rel: 'during' }, ACTOR);
                linkTasks(db, made.id, tasks);
                out.created += 1;
                continue;
            }
            if (lifelog.updateEpisode(db, row.id, input, ACTOR, at).status === 'updated') {
                db.prepare('UPDATE work_episodes SET end_at = ? WHERE key = ?').run(end, key);
                out.changed += 1;
            }
            linkTasks(db, row.id, tasks);
        }
        // What the signals no longer give. A project that was deleted takes nothing with it
        const keys = new Set(plan.map((p) => p.key));
        const mine = db.prepare(`SELECT e.id, w.key FROM work_episodes w JOIN lifelog_episodes e ON e.id = w.episode_id JOIN projects p ON p.slug = w.project
            WHERE e.status = 'active' AND w.start_at >= ? AND w.start_at < ?`).all(since, to);
        for (const e of mine) {
            if (keys.has(e.key) || touched(db, e.id)) continue;
            lifelog.updateEpisode(db, e.id, { status: 'cancelled', note: 'work' }, ACTOR, at);
            linkTasks(db, e.id, []);
            out.cancelled += 1;
        }
        return out;
    })();
}

let last = null; // what the signals looked like when nothing was left to wait for

// The last two days, only when there is something new. A failure is logged without details: the message may be about a row.
function run(db, now = Date.now()) {
    try {
        const newest = db.prepare(`SELECT (SELECT MAX(id) FROM work_signals) AS a, (SELECT MAX(end_at) FROM work_signals WHERE start_at >= @since) AS b,
            (SELECT MAX(id) FROM work_presence) AS c, (SELECT MAX(id) FROM agent_task_log WHERE status = 'done') AS d,
            (SELECT COUNT(*) FROM agent_tasks WHERE status = 'done') AS e`).get({ since: now - DAY });
        const state = JSON.stringify([newest, settings.get(db, 'lifelog_from_work')]);
        if (state === last) return null;
        const out = write(db, now - BACK_MS, now, now);
        last = out.waiting ? null : state;
        return out;
    } catch (err) {
        console.error('work episodes failed:', err.code || err.name);
        return null;
    }
}

// After the signals of a range were removed (services/lifelog.js): an episode that reaches into it is worked out again, and the keys of what lay
// inside go too. Without signals nothing is filed there again.
function forgetRange(db, from, to, now = Date.now()) {
    const lo = Date.parse(from);
    const hi = Date.parse(to);
    try {
        write(db, lo - DAY, Math.min(hi, now) + 1, now);
    } catch (err) {
        console.error('work episodes failed:', err.code || err.name);
    }
    db.prepare('DELETE FROM work_episodes WHERE start_at >= ? AND end_at <= ? AND episode_id NOT IN (SELECT id FROM lifelog_episodes)').run(lo, hi);
}

// The line for a local day, from the active entries filed here: [{ project: { slug, title }, minutes, sessions }], the most work first. Minutes of
// work, not from start to end: as this file last wrote them in the detail, whose revision stays when the entry is edited or the signals are gone.
const forDay = (db, date) => addUp(db, 'e.local_date = ?', [date]);
// The entries that began from `lo` up to `hi` (ms)
const forSpan = (db, lo, hi) => addUp(db, 'e.start_at >= ? AND e.start_at < ?', [new Date(lo).toISOString(), new Date(hi).toISOString()]);

function addUp(db, where, args) {
    const wrote = db.prepare('SELECT snapshot FROM lifelog_episode_revisions WHERE episode_id = ? AND actor = ? ORDER BY rev DESC LIMIT 1');
    const name = db.prepare('SELECT title FROM projects WHERE slug = ?');
    const by = new Map();
    for (const e of db.prepare(`SELECT DISTINCT e.id, e.start_at, e.end_at, w.project AS slug FROM work_episodes w JOIN lifelog_episodes e ON e.id = w.episode_id
        WHERE ${where} AND e.kind = 'work' AND e.source = 'derived' AND e.status = 'active'`).all(...args)) {
        const { detail } = JSON.parse(wrote.get(e.id, ACTOR)?.snapshot || '{}');
        const [, hours, min] = /^Auto: work \([^)]*\)\. (?:(\d+) hours?)? ?(?:(\d+) minutes?)?/.exec(detail || '') || [];
        const span = e.end_at ? Math.round((Date.parse(e.end_at) - Date.parse(e.start_at)) / MIN) : Infinity; // he can have made it shorter
        if (!by.has(e.slug)) by.set(e.slug, { project: { slug: e.slug, title: name.get(e.slug)?.title || e.slug }, minutes: 0, sessions: 0 });
        const p = by.get(e.slug);
        p.minutes += Math.min(Number(hours || 0) * 60 + Number(min || 0), span);
        p.sessions += 1;
    }
    return [...by.values()].sort((a, b) => b.minutes - a.minutes);
}

// The finished tasks linked to these entries, with their titles: only for a reader that may see agent tasks. [{ episode_id, id, title }]
function finishedOn(db, date) {
    if (!domains.isEnabled(db, 'agent_tasks')) return [];
    return db.prepare(`SELECT DISTINCT e.id AS episode_id, t.id, t.title FROM links l JOIN agent_tasks t ON l.from_id = CAST(t.id AS TEXT)
        JOIN lifelog_episodes e ON l.to_id = CAST(e.id AS TEXT)
        WHERE l.from_domain = 'agent_tasks' AND l.to_domain = 'lifelog' AND l.rel = 'during' AND l.actor = ? AND e.local_date = ? ORDER BY t.id`).all(ACTOR, date);
}

function start(getDb) {
    const tick = () => { try { run(getDb()); } catch (err) { console.error('work episodes failed:', err.code || err.name); } };
    setInterval(tick, EVERY_MS).unref();
}
const reset = () => { last = null; };

module.exports = { planFor, write, run, forDay, forSpan, finishedOn, forgetRange, start, reset };
