// The Overview page: where he is, what waits for him, what is due, what was worked on, and one line on the hub's own health. Admin only, read only.
const agentTasks = require('./agentTasks');
const briefing = require('./briefing');
const deadlines = require('./deadlines');
const screens = require('./liveScreens');
const trips = require('./trips');
const { hubTz, homeTz, todayIn } = require('./lib/tz');

const DAY_MS = 86400000;
const WORK_DAYS = 14;
const TOP = 4;
const DUE = 5;
const LATEST = 6;
const SOON_DAYS = 60;

const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
const firstSentence = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0]; return t.length > 180 ? `${t.slice(0, 179).trimEnd()}…` : t; };

// The running trip, else the next one that starts soon
function trip(db, now) {
    const list = trips.upcoming(db, { days: SOON_DAYS, now });
    const t = list.find((x) => x.phase === 'ongoing' && x.start_date && x.end_date) || list.find((x) => x.phase === 'upcoming');
    if (!t) return null;
    const legs = trips.get(db, t.id, { now }).flights.filter((f) => f.status !== 'cancelled').map((f) => ({
        from: f.origin_iata, to: f.dest_iata, dep: f.est_dep || f.sched_dep, arr: f.actual_arr || f.est_arr || f.sched_arr, dep_date: f.dep_local_date,
    })).map((f) => ({ ...f, done: Date.parse(f.arr) <= now.getTime() }));
    const today = todayIn(hubTz(db, now), now);
    return {
        id: t.id, title: t.title, destination: t.destination, phase: t.phase, start_date: t.start_date, end_date: t.end_date, days_to_start: t.days_to_start, days_left: t.days_left,
        day: t.phase === 'ongoing' ? dayDiff(t.start_date, today) + 1 : null, days: t.start_date && t.end_date ? dayDiff(t.start_date, t.end_date) + 1 : null, legs,
    };
}

function needs(db, now) {
    const prs = agentTasks.list(db, { to_merge: true, limit: 20 }, { now }).map((t) => ({
        id: `pr:${t.id}`, domain: 'agent_tasks', severity: 'attention', text: `PR #${t.pr.number}: ${t.title}`,
        detail: !t.pr.reviews ? 'Not reviewed yet' : t.pr.new_commits ? 'New commits since the review' : 'Reviewed, ready to merge', url: t.pr.url,
    }));
    const rest = briefing.collect(db, { days: 14, cap: Infinity, now }).attention.map((i) => ({ id: i.id, domain: i.domain, severity: i.severity, text: i.text }));
    return [...rest.filter((i) => i.severity === 'urgent'), ...prs, ...rest.filter((i) => i.severity !== 'urgent')];
}

// Project log entries per day: the busiest projects by name, the rest together
function work(db, now, tz) {
    const today = todayIn(tz, now);
    const days = Array.from({ length: WORK_DAYS }, (_, i) => new Date(Date.parse(today) - (WORK_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10));
    const rows = db.prepare('SELECT p.slug, p.title, l.at FROM project_log l JOIN projects p ON p.id = l.project_id WHERE l.at >= ?').all(new Date(now.getTime() - (WORK_DAYS + 1) * DAY_MS).toISOString())
        .map((r) => ({ ...r, day: todayIn(tz, new Date(r.at)) })).filter((r) => r.day >= days[0] && r.day <= today);
    const totals = new Map();
    for (const r of rows) totals.set(r.slug, { slug: r.slug, title: r.title, n: (totals.get(r.slug)?.n || 0) + 1 });
    const top = [...totals.values()].sort((a, b) => b.n - a.n || a.title.localeCompare(b.title)).slice(0, TOP);
    const index = new Map(top.map((t, i) => [t.slug, i]));
    const values = days.map(() => Array(top.length + 1).fill(0));
    for (const r of rows) values[days.indexOf(r.day)][index.get(r.slug) ?? top.length] += 1;
    return { days, projects: top, values, total: rows.length };
}

function agents(db, now) {
    const names = new Map(screens.agents(db).map((a) => [a.key, a.name])); // the names picked for the Live screen
    const nameOf = (key) => names.get(key) || screens.plain(key);
    const calls = db.prepare("SELECT actor, COUNT(*) AS calls FROM audit_log WHERE action = 'mcp_call' AND at >= ? GROUP BY actor ORDER BY calls DESC, actor LIMIT 5").all(new Date(now.getTime() - DAY_MS).toISOString())
        .map((r) => ({ name: nameOf(r.actor), calls: r.calls }));
    const by = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM agent_tasks GROUP BY status').all().map((r) => [r.status, r.n]));
    const working = agentTasks.list(db, { status: 'claimed', limit: 5 }, { now }).map((t) => ({ id: t.id, title: t.title, by: nameOf(t.claimed_by) }));
    return { calls, tasks: { open: by.open || 0, claimed: by.claimed || 0, done: by.done || 0 }, working };
}

const latest = (db) => db.prepare(`SELECT l.id, l.at, l.type, l.text, p.slug, p.title FROM project_log l JOIN projects p ON p.id = l.project_id
    WHERE l.type IN ('shipped', 'decision', 'blocker') ORDER BY l.at DESC, l.id DESC LIMIT ?`).all(LATEST).map(({ text, ...r }) => ({ ...r, text: firstSentence(text) }));

function collect(db, { now = new Date() } = {}) {
    const tz = hubTz(db, now);
    const part = (fn) => { try { return fn(); } catch (err) { console.error('overview part failed:', err.message); return null; } }; // one broken part leaves the rest
    return {
        at: now.toISOString(), tz, home_tz: homeTz(db), trip: part(() => trip(db, now)), needs: part(() => needs(db, now)),
        due: part(() => deadlines.upcoming(db, { days: 365, limit: DUE, now }).map((d) => ({ id: d.id, title: d.title, kind: d.kind, due_date: d.due_date, days_left: d.days_left, window: d.window }))),
        work: part(() => work(db, now, tz)), agents: part(() => agents(db, now)), latest: part(() => latest(db)),
    };
}

module.exports = { collect };
