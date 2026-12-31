// What agents worked on in one local day, by agent and project, for the digest and other readers of the lifelog. It stands beside the episodes and is
// none itself: the lifelog is Atit's own day. Worked out when it is asked for, nothing is stored.
// MINUTES  time with a step in hand, helpers included (services/work.js); null for an agent that sends no signals. with_atit_minutes: the part with
//          Atit (work.withAtit).
// CHANGES  what it changed in the hub and through connected tools, from the activity log, where the project is known.
// Names of projects only, as in the titles of the work episodes. Titles of finished tasks need `tasks`: a reader that may see agent tasks.
const { attach } = require('./activityItems');
const graph = require('./graph');
const liveFeed = require('./liveFeed');
const liveScreens = require('./liveScreens');
const { startOfDay, zoneOn } = require('./lib/tz');
const work = require('./work');

const MIN = 60 * 1000;
const DAY_MS = 24 * 60 * MIN;
const TASKS_MAX = 10;
const overlap = ([a, b], [c, d]) => [Math.max(a, c), Math.min(b, d)];

function projectOf(db, e, seen) {
    if (e.about?.project) return e.about.project.slug;
    if (!e.item) return null;
    if (e.item.domain === 'projects') return e.item.id;
    const key = `${e.item.domain}:${e.item.id}`;
    if (!seen.has(key)) {
        let up = null;
        try { up = graph.partOf(db, e.item).parents.find((p) => p.domain === 'projects')?.id ?? null; } catch (err) { up = null; }
        seen.set(key, up);
    }
    return seen.get(key);
}

// What the agents (a Map or Set of their keys) changed from `lo` up to `hi`, by time: [{ agent, at, slug (or null) }]. services/agentsBoard.js uses it too.
function changes(db, lo, hi, agents) {
    const writes = new Map(); // connector and tool -> whether it changes something
    const isWrite = (d) => {
        const key = JSON.stringify([d.connector, d.tool]);
        if (!writes.has(key)) writes.set(key, liveFeed.isWrite(d, db));
        return writes.get(key);
    };
    // A change is recorded twice, the call and its own row: the call counts only for a connected tool
    const rows = db.prepare(`SELECT * FROM audit_log WHERE at >= ? AND at < ? AND (action != 'mcp_call' OR detail LIKE '%"connector"%') ORDER BY id`)
        .all(new Date(lo).toISOString(), new Date(hi).toISOString())
        .filter((r) => agents.has(r.actor) && !r.action.startsWith('link_')).map((r) => { try { return { ...r, detail: JSON.parse(r.detail) }; } catch (err) { return null; } })
        .filter((r) => r?.detail && (r.action !== 'mcp_call' || (r.detail.connector && r.detail.ok === true && isWrite(r.detail))));
    const seen = new Map();
    return attach(db, rows).map((e) => ({ agent: e.actor, at: Date.parse(e.at), slug: projectOf(db, e, seen) }));
}

// [{ agent, project: { slug, title }, minutes, with_atit_minutes, kinds, changes, tasks_finished, tasks? }], the most work first
function forDay(db, date, opts) {
    const next = new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
    const lo = Number(startOfDay(date, zoneOn(db, date)));
    return forSpan(db, lo, Number(startOfDay(next, zoneOn(db, next))), opts);
}

// The same from `lo` up to `hi` (ms)
function forSpan(db, lo, hi, { tasks = false } = {}) {
    const span = [new Date(lo).toISOString(), new Date(hi).toISOString()];
    const groups = new Map();
    const group = (agent, slug) => {
        const key = JSON.stringify([agent, slug]);
        if (!groups.has(key)) groups.set(key, { agent, slug, pairs: [], kinds: new Map(), changes: 0, done: new Set() });
        return groups.get(key);
    };

    for (const s of work.steps(db, lo, hi)) {
        if (!s.slug) continue;
        const g = group(s.agent, s.slug);
        const pair = overlap([s.start_at, s.end_at], [lo, hi]);
        g.pairs.push(pair);
        g.kinds.set(s.kind, (g.kinds.get(s.kind) || 0) + pair[1] - pair[0]);
    }

    const names = new Map(liveScreens.agents(db).map((a) => [a.key, a.name]));
    for (const c of changes(db, lo, hi, names)) if (c.slug) group(c.agent, c.slug).changes += 1;

    for (const t of db.prepare(`SELECT DISTINCT l.actor, t.title, p.slug FROM agent_task_log l JOIN agent_tasks t ON t.id = l.task_id JOIN projects p ON p.id = t.project_id
        WHERE l.status = 'done' AND t.status = 'done' AND l.at >= ? AND l.at < ? ORDER BY l.id`).all(...span)) {
        if (names.has(t.actor)) group(t.actor, t.slug).done.add(t.title);
    }

    const wrote = work.messages(db, lo, hi);
    const title = db.prepare('SELECT title FROM projects WHERE slug = ?');
    return [...groups.values()].map((g) => {
        const beside = work.withAtit(wrote, g, g.pairs);
        const minutes = (pairs) => (g.pairs.length ? Math.round(work.union(pairs) / MIN) : null);
        return {
            agent: names.get(g.agent) || liveScreens.plain(g.agent), project: { slug: g.slug, title: title.get(g.slug)?.title || g.slug },
            minutes: minutes(g.pairs), with_atit_minutes: minutes(beside),
            kinds: [...g.kinds].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind]) => kind),
            changes: g.changes, tasks_finished: g.done.size, ...(tasks && g.done.size ? { tasks: [...g.done].slice(0, TASKS_MAX) } : {}),
        };
    }).sort((a, b) => (b.minutes || 0) - (a.minutes || 0) || b.changes - a.changes);
}

module.exports = { forDay, forSpan, changes, projectOf };
