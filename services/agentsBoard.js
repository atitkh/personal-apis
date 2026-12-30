// Who works on what, for the Agents pages of the dashboard: all agents, or one, over a day, a week (from Monday) or a month. Worked out when it is
// asked for, nothing is stored. Admin only: agents the screens hide are in it (`shown` false), with every name.
// TIMES    UTC ms; dates are local (services/lib/tz.js). Minutes are whole numbers.
// MINUTES  time with a step in hand, helpers included, overlapping steps once (as in services/agentDay.js). helper_minutes: when helpers were at it,
//          a part of the minutes. with_atit_minutes: work.withAtit. An agent whose signals begin after the range, or that sends none
//          (`measured` false), has null: it is never estimated.
// PROJECTS an agent that works in two at once counts in both, so together they can be more than its minutes. project null: not known.
// KINDS    time in which several kinds go on is shared between them, so they add up to the minutes.
// LANES    only for a day: stretches (work.stretches) cut at midnight, or for an agent that is not measured its single actions as points.
const agentDay = require('./agentDay');
const { HubError } = require('./errors');
const liveFeed = require('./liveFeed');
const liveScreens = require('./liveScreens');
const { attach } = require('./activityItems');
const { hubTz, todayIn, startOfDay, zoneOn } = require('./lib/tz');
const work = require('./work');

const MIN = 60 * 1000;
const DAY_MS = 24 * 60 * MIN;
const LAST_MS = 14 * DAY_MS; // how far back the last action of an agent is looked for
const POINTS_MAX = 500;      // of one agent, the newest
const FOLDERS_MAX = 6;
const TASKS_MAX = 100;
const SPANS = ['day', 'week', 'month'];
const KINDS = ['building', 'reading', 'testing', 'editing', 'deploying', 'other'];
const LIKE = { searching: 'reading', browsing: 'reading', looking: 'reading' };
// The number of the kind, in SQL
const KIND = `CASE kind ${[...KINDS.map((k) => [k, k]), ...Object.entries(LIKE)].map(([from, to]) => `WHEN '${from}' THEN ${KINDS.indexOf(to)}`).join(' ')} ELSE ${KINDS.length - 1} END`;
const FULL = { titles: true, notes: true, personal: true, view: 'tiles', hidden: true };

const minutes = (ms) => Math.round(ms / MIN);
const iso = (ms) => new Date(ms).toISOString();
const sum = (pairs) => pairs.reduce((n, [a, b]) => n + b - a, 0);
const move = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/* ---------- the range ---------- */

function rangeOf(db, { span = 'day', date } = {}, now = Date.now()) {
    if (!SPANS.includes(span)) throw new HubError(400, 'bad_request', 'span is day, week or month.');
    const today = todayIn(hubTz(db, new Date(now)), new Date(now));
    const on = date === undefined || date === '' ? today : date;
    if (typeof on !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(on) || Number.isNaN(Date.parse(`${on}T00:00:00Z`)) || move(on, 0) !== on) throw new HubError(400, 'bad_request', 'date is a day like 2026-11-10.');
    let first = on;
    let after = move(on, 1);
    if (span === 'week') { first = move(on, -((new Date(`${on}T00:00:00Z`).getUTCDay() + 6) % 7)); after = move(first, 7); }
    if (span === 'month') { first = `${on.slice(0, 7)}-01`; after = `${move(first, 31).slice(0, 7)}-01`; }
    const before = move(first, -1);
    const days = [];
    for (let d = first; d < after; d = move(d, 1)) days.push({ date: d, start: Number(startOfDay(d, zoneOn(db, d, new Date(now)))) });
    const end = Number(startOfDay(after, zoneOn(db, after, new Date(now))));
    days.forEach((d, i) => { d.end = i + 1 < days.length ? days[i + 1].start : end; });
    return {
        span, date: on, first, last: move(after, -1), today, tz: zoneOn(db, on, new Date(now)), start: days[0].start, end,
        previous: span === 'day' ? before : span === 'week' ? move(first, -7) : `${before.slice(0, 7)}-01`,
        next: after <= today ? after : null, days,
    };
}

/* ---------- pairs of [start, end], by their start and apart from each other ---------- */

// Adds a pair that starts no earlier than the ones before it
function add(list, a, b) {
    const last = list[list.length - 1];
    if (last && a <= last[1]) { if (b > last[1]) last[1] = b; } else list.push([a, b]);
}
function merged(pairs) {
    const out = [];
    for (const [a, b] of pairs.sort((x, y) => x[0] - y[0])) if (b > a) add(out, a, b);
    return out;
}
function cut(list, lo, hi) {
    const out = [];
    let i = 0;
    for (let n = list.length; i < n;) { const mid = (i + n) >> 1; if (list[mid][1] <= lo) i = mid + 1; else n = mid; }
    for (; i < list.length && list[i][0] < hi; i++) out.push([Math.max(list[i][0], lo), Math.min(list[i][1], hi)]);
    return out;
}
const kindsList = (ms) => KINDS.map((kind, k) => ({ kind, minutes: minutes(ms[k]) }));
const zeros = () => KINDS.map(() => 0);
const plus = (to, from) => from.forEach((n, i) => { to[i] += n; });

/* ---------- reading ---------- */

// Moves the clock of an agent on: the time until then goes to its day and, in equal parts, to the kinds that go on
function advance(g, days, to) {
    while (g.at < to) {
        while (days[g.day].end <= g.at) g.day += 1;
        let stop = Math.min(to, days[g.day].end);
        let n = 0;
        for (const end of g.until) if (end > g.at) { n += 1; if (end < stop) stop = end; }
        if (!n) { g.at = to; return; }
        const ms = g.days[g.day];
        for (let k = 0; k < ms.length; k++) if (g.until[k] > g.at) ms[k] += (stop - g.at) / n;
        g.at = stop;
    }
}

// The kept signals of the range: agent -> { days: ms of each kind for each day, helpers: ms, projects: slug or null -> pairs, folders: slug -> folder -> ms }.
// Read in one go by their start: until holds when each kind ends as far as is known.
const nothing = (r) => ({ at: r.start, day: 0, until: zeros(), days: r.days.map(zeros), helpers: 0, helped: 0, projects: new Map(), folders: new Map() });
function gather(db, r, slugs, only) {
    const by = new Map();
    // Each column as one JSON text, with small numbers: a month can have 200,000 rows, and handing them over one by one takes most of the time.
    // `what` is the project, the kind and whether a helper did it, in one number.
    const columns = ['agent', 'start_at - @start', 'end_at - start_at', `COALESCE(project_id, 0) * 16 + ${KIND} * 2 + helper`, ...(only === null ? [] : ['folder'])];
    const [agents, starts, lengths, whats, folders] = db.prepare(`SELECT ${columns.map((c) => `json_group_array(${c})`).join(', ')} FROM (SELECT * FROM work_signals
        WHERE start_at >= @since AND start_at < @end AND end_at > @start AND (@only IS NULL OR agent = @only) ORDER BY start_at)`).raw()
        .get({ since: r.start - work.LONGEST_MS, start: r.start, end: r.end, only }).map((text) => JSON.parse(text));
    for (let i = 0; i < agents.length; i++) {
        const agent = agents[i];
        const from = r.start + starts[i];
        const a = Math.max(from, r.start);
        const b = Math.min(from + lengths[i], r.end);
        const folder = folders && folders[i];
        let g = by.get(agent);
        if (!g) by.set(agent, g = nothing(r));
        const slug = slugs.get(whats[i] >> 4) ?? null;
        const k = (whats[i] >> 1) & 7;
        if (a > g.at) advance(g, r.days, a);
        if (b > g.until[k]) g.until[k] = b;
        if (whats[i] & 1 && b > g.helped) { g.helpers += b - Math.max(a, g.helped); g.helped = b; }
        let pairs = g.projects.get(slug);
        if (!pairs) g.projects.set(slug, pairs = []);
        add(pairs, a, b);
        if (only && slug && folder) {
            let f = g.folders.get(slug);
            if (!f) g.folders.set(slug, f = new Map());
            const top = folder.split('/')[0];
            f.set(top, (f.get(top) || 0) + b - a);
        }
    }
    for (const g of by.values()) advance(g, r.days, r.end);
    return by;
}

// Tasks an agent finished in the range and that are still finished, the last first: [{ agent, id, title, slug, at, pr }]
function finished(db, r) {
    const seen = new Set();
    return db.prepare(`SELECT l.actor AS agent, t.id, t.title, p.slug, l.at, x.repo, x.number, x.url, x.state FROM agent_task_log l JOIN agent_tasks t ON t.id = l.task_id
        LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN task_prs x ON x.task_id = t.id
        WHERE l.status = 'done' AND t.status = 'done' AND l.at >= ? AND l.at < ? ORDER BY l.id DESC`).all(iso(r.start), iso(r.end))
        .filter((t) => { const key = `${t.id} ${t.agent}`; return !seen.has(key) && seen.add(key); })
        .map(({ repo, number, url, state, at, ...t }) => ({ ...t, at: Date.parse(at), pr: repo ? { repo, number, url, state } : null }));
}

// Events of the live view, as a page can show them
const actionOf = (e, project = null) => ({ at: e.at, project, change: e.change, verb: e.verb, what: e.what || null, title: e.title || null });
const parsed = (rows) => rows.map((r) => { try { return { ...r, detail: JSON.parse(r.detail) }; } catch (err) { return { ...r, detail: null }; } });
const actionsBetween = (db, key, from, to, limit) => parsed(db.prepare('SELECT id, at, actor, action, detail FROM audit_log WHERE at >= ? AND at < ? AND actor = ? ORDER BY at DESC LIMIT ?').all(iso(from), iso(to), key, limit));

// What it did last, from its signals or the activity log: { at, kind, project, folder } or { at, project, change, verb, what, title }
function lastOf(db, key, measured, now) {
    const s = measured && db.prepare(`SELECT s.kind, s.folder, COALESCE(s.end_at, s.start_at) AS at, p.slug, p.title FROM work_signals s LEFT JOIN projects p ON p.id = s.project_id
        WHERE s.agent = ? AND s.start_at >= ? ORDER BY s.start_at DESC LIMIT 1`).get(key, now - LAST_MS);
    const e = liveFeed.eventsOf(db, actionsBetween(db, key, now - LAST_MS, now + MIN, 20), FULL).pop();
    if (s && (!e || s.at >= e.at)) return { at: s.at, kind: s.kind, project: s.slug ? { slug: s.slug, title: s.title } : null, folder: s.folder };
    return e ? actionOf(e) : null;
}

// Since when there are signals: agent -> ms. Most are found at the start of the index; only the others need all of it.
function sinceOf(db) {
    const first = db.prepare('SELECT start_at AS at FROM work_signals WHERE agent = ? ORDER BY start_at LIMIT 1');
    const early = db.prepare('SELECT DISTINCT agent FROM (SELECT agent FROM work_signals ORDER BY start_at LIMIT 1000)').all().map((s) => s.agent);
    const rest = db.prepare('SELECT agent, MIN(start_at) AS at FROM work_signals WHERE agent NOT IN (SELECT value FROM json_each(?)) GROUP BY agent').all(JSON.stringify(early));
    return new Map([...early.map((agent) => [agent, first.get(agent).at]), ...rest.map((s) => [s.agent, s.at])]);
}

/* ---------- putting it together ---------- */

function read(db, query, now, only = null) {
    const r = rangeOf(db, query, now);
    const live = liveFeed.peek(db, FULL, now).data; // first: it makes known who it sees for the first time
    const since = sinceOf(db);
    const known = liveScreens.agentsFor(db, [...since.keys()]);
    if (only !== null && !known.has(only)) throw new HubError(404, 'not_found', 'There is no such agent.');
    const agents = [...known.values()].filter((a) => only === null || a.key === only);
    const projects = db.prepare('SELECT id, slug, title FROM projects').all();
    const titles = new Map(projects.map((p) => [p.slug, p.title]));
    const named = (slug) => (slug ? { slug, title: titles.get(slug) || slug } : null);
    const signals = gather(db, r, new Map(projects.map((p) => [p.id, p.slug])), only);
    const wrote = work.messages(db, r.start, r.end);
    const changes = agentDay.changes(db, r.start, r.end, new Set(agents.map((a) => a.key)));
    const done = finished(db, r);
    const stretches = r.span === 'day' ? work.stretches(db, { from: r.start, to: r.end }) : [];

    const list = agents.map((a) => {
        const { key } = a;
        const w = live.working.find((x) => x.key === key);
        const g = signals.get(key) || nothing(r);
        const timed = since.has(key) && since.get(key) < r.end;
        const own = { n: 0, days: r.days.map(() => 0), slugs: new Map() };
        for (const c of changes) {
            if (c.agent !== key) continue;
            own.n += 1;
            own.slugs.set(c.slug, (own.slugs.get(c.slug) || 0) + 1);
            own.days[r.days.findIndex((d) => c.at < d.end)] += 1;
        }
        const tasks = done.filter((t) => t.agent === key);
        const beside = new Map([...g.projects].map(([slug, pairs]) => [slug, merged(work.withAtit(wrote, { agent: key, slug }, pairs))]));
        const present = merged([...beside.values()].flat().map((p) => [...p]));
        const time = (ms) => (timed ? minutes(ms) : null);
        const kinds = zeros(); // of the whole range, in ms
        const total = (ms) => ms.reduce((n, x) => n + x, 0);
        const days = r.days.map((d, i) => {
            plus(kinds, g.days[i]);
            const there = since.has(key) && since.get(key) < d.end && d.start <= now;
            return {
                date: d.date, minutes: there ? minutes(total(g.days[i])) : null, with_atit_minutes: there ? minutes(sum(cut(present, d.start, d.end))) : null,
                kinds: there ? kindsList(g.days[i]) : null, changes: own.days[i], tasks_finished: tasks.filter((t) => t.at >= d.start && t.at < d.end).length,
            };
        });
        const slugs = new Set([...g.projects.keys(), ...own.slugs.keys(), ...tasks.map((t) => t.slug)]);
        return {
            kinds, tasks, days, g,
            shape: {
                key, name: a.name, colour: a.colour, shown: a.shown, measured: since.has(key), since: since.get(key) ?? null,
                now: w ? { since: w.since, last: w.last, work: w.work, task: w.task, head: w.head, tool: w.tool, steps: w.steps, done: w.done } : null, last: lastOf(db, key, since.has(key), now),
                minutes: time(total(kinds)), with_atit_minutes: time(sum(present)), helper_minutes: time(g.helpers), changes: own.n, tasks_finished: tasks.length,
            },
            projects: [...slugs].map((slug) => {
                const pairs = g.projects.get(slug);
                return {
                    project: named(slug), minutes: pairs ? minutes(sum(pairs)) : null, with_atit_minutes: pairs ? minutes(sum(beside.get(slug))) : null,
                    changes: own.slugs.get(slug) || 0, tasks_finished: tasks.filter((t) => t.slug === slug).length,
                };
            }).sort(most),
            lane: r.span === 'day' ? laneOf(db, r, key, since.has(key), stretches, wrote, named) : null,
        };
    });
    const signalsSince = since.size ? Math.min(...since.values()) : null;
    return { range: r, signals_since: signalsSince, list, named };
}
const most = (x, y) => (y.minutes || 0) - (x.minutes || 0) || y.changes - x.changes;

function laneOf(db, r, key, measured, stretches, wrote, named) {
    const lane = {
        stretches: stretches.filter((s) => s.agent === key && (s.start >= r.start || s.end > r.start)).map((s) => {
            const [start, end] = [Math.max(s.start, r.start), Math.min(s.end, r.end)];
            const beside = merged(work.withAtit(wrote, { agent: key, slug: s.project ? s.project.slug : null }, [[start, end]]));
            return { start, end, project: s.project, with_atit: beside.map(([a, b]) => ({ start: a, end: b })) };
        }),
        wrote: (wrote.get(key) || []).filter((m) => m.at >= r.start && m.at < r.end).map((m) => ({ at: m.at, project: named(m.slug) })),
        points: [],
    };
    if (measured) return lane;
    const rows = actionsBetween(db, key, r.start, r.end, POINTS_MAX);
    const seen = new Map();
    const slugs = new Map(attach(db, rows).map((e) => [e.id, agentDay.projectOf(db, e, seen)]));
    lane.points = liveFeed.eventsOf(db, rows, FULL).map((e) => actionOf(e, named(slugs.get(e.id))));
    return lane;
}

// All agents
function all(db, query, now = Date.now()) {
    const { range, signals_since, list: every } = read(db, query, now);
    // The most work first; one with nothing in the range and nothing in hand is left out, unless that is all of them
    const busy = every.filter(({ shape: a }) => a.minutes || a.changes || a.tasks_finished || a.now);
    const list = (busy.length ? busy : every).sort((x, y) => most(x.shape, y.shape));
    const projects = new Map();
    const kinds = zeros();
    for (const a of list) {
        plus(kinds, a.kinds);
        for (const p of a.projects) {
            const key = p.project && p.project.slug;
            const t = projects.get(key) || { project: p.project, minutes: null, with_atit_minutes: null, changes: 0, tasks_finished: 0 };
            if (p.minutes !== null) { t.minutes += p.minutes; t.with_atit_minutes += p.with_atit_minutes; }
            t.changes += p.changes;
            t.tasks_finished += p.tasks_finished;
            projects.set(key, t);
        }
    }
    return {
        now, range, signals_since,
        agents: list.map((a) => ({ ...a.shape, ...(range.span === 'day' ? { lane: a.lane } : { days: a.days.map(({ kinds: k, ...d }) => d) }) })),
        projects: [...projects.values()].sort(most), kinds: kindsList(kinds),
    };
}

// One agent, by its key
function one(db, key, query, now = Date.now()) {
    const { range, signals_since, list: [a], named } = read(db, query, now, String(key));
    const task = (t, state, at) => ({ id: t.id, title: t.title, project: named(t.slug), state, at, pr: t.pr || null });
    const open = db.prepare(`SELECT t.id, t.title, t.status, t.claimed_at, t.created_at, p.slug FROM agent_tasks t LEFT JOIN projects p ON p.id = t.project_id
        WHERE (t.status IN ('claimed', 'blocked') AND t.claimed_by = @key) OR (t.status = 'open' AND t.assignee = @key) ORDER BY t.status = 'open', t.claimed_at DESC, t.id LIMIT ${TASKS_MAX}`).all({ key: a.shape.key });
    return {
        now, range, signals_since, agent: a.shape, kinds: a.shape.minutes === null ? null : kindsList(a.kinds),
        ...(range.span === 'day' ? { lane: a.lane } : { days: a.days }),
        projects: a.projects.map((p) => {
            const slug = p.project && p.project.slug;
            const tasks = a.tasks.filter((t) => t.slug === slug);
            return {
                ...p, folders: [...(a.g.folders.get(slug) || [])].sort((x, y) => y[1] - x[1]).slice(0, FOLDERS_MAX).map(([folder]) => folder),
                finished: tasks.slice(0, TASKS_MAX).map((t) => ({ id: t.id, title: t.title, at: t.at })), pull_requests: new Set(tasks.filter((t) => t.pr).map((t) => `${t.pr.repo}#${t.pr.number}`)).size,
            };
        }),
        tasks: [
            ...open.map((t) => task(t, t.status === 'open' ? 'next' : t.status, Date.parse(t.claimed_at || t.created_at))),
            ...a.tasks.slice(0, TASKS_MAX).map((t) => task(t, 'finished', t.at)),
        ],
    };
}

module.exports = { all, one, rangeOf };
