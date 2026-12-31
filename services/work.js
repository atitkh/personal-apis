// Reads the kept work signals (services/signalStore.js) for pages and the lifelog. Times in and out are UTC ms.
//
// TIME     overlapping steps of one agent count once; what its helpers did is counted the same way, but separately (helper_ms). Agents are
//          added up. A step of unknown length counts as a step (`unknown`) and takes no time.
// STRETCH  work of one agent, helpers included, in one project, until a pause of more than PAUSE_MS.
// PRESENT  Atit wrote to that agent during the stretch or up to NEAR_MS before it. `named` says whether one of these messages was in the
//          same project: an agent has several chats, and a message in one says little about work in another.
// WITH ATIT (withAtit) the part of some work within NEAR_MS after a message to that agent. A message about another project does not count; where the
//          project of the message or of the work is not known, it does.
const { hubTz, zoneOn, todayIn, startOfDay } = require('./lib/tz');

const PAUSE_MS = 15 * 60 * 1000;
const NEAR_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 3600000;
const LONGEST_MS = 2 * 3600000; // no step is longer (signals.js knows one for an hour), so the index on the start is enough

function rows(db, from, to, { agent = null, project = null } = {}) {
    return db.prepare(`SELECT s.agent, s.kind, s.folder, s.start_at, COALESCE(s.end_at, s.start_at) AS end_at, s.ms, s.helper, p.slug, p.title
        FROM work_signals s LEFT JOIN projects p ON p.id = s.project_id
        WHERE s.start_at >= @since AND s.start_at < @to AND COALESCE(s.end_at, s.start_at) >= @from
          AND (@agent IS NULL OR s.agent = @agent) AND (@project IS NULL OR p.slug = @project)
        ORDER BY s.start_at, s.id`).all({ since: from - LONGEST_MS, from, to, agent, project });
}
const projectOf = (r) => (r.slug ? { slug: r.slug, title: r.title } : null);

// Length of the union of [start, end] pairs
function union(pairs) {
    let total = 0;
    let until = -Infinity;
    for (const [a, b] of pairs.slice().sort((x, y) => x[0] - y[0])) {
        if (b > until) { total += b - Math.max(a, until); until = b; }
    }
    return total;
}

// What Atit wrote that can count for work in the range: agent -> [{ at, slug }] by time
function messages(db, from, to) {
    const by = new Map();
    for (const { agent, at, slug } of db.prepare(`SELECT w.agent, w.at, p.slug FROM work_presence w LEFT JOIN projects p ON p.id = w.project_id
        WHERE w.at >= ? AND w.at <= ? ORDER BY w.at`).all(from - NEAR_MS, to)) {
        if (!by.has(agent)) by.set(agent, []);
        by.get(agent).push({ at, slug });
    }
    return by;
}

// The parts with Atit of [start, end] pairs of one agent in one project (slug, or null). They can overlap (union) and be a moment without length.
function withAtit(wrote, { agent, slug }, pairs) {
    const near = (wrote.get(agent) || []).filter((m) => m.slug === null || slug === null || m.slug === slug);
    const parts = [];
    for (const [a, b] of pairs) {
        let lo = 0;
        for (let hi = near.length; lo < hi;) { const mid = (lo + hi) >> 1; if (near[mid].at < a - NEAR_MS) lo = mid + 1; else hi = mid; }
        for (let i = lo; i < near.length && near[i].at <= b; i++) parts.push([Math.max(near[i].at, a), Math.min(near[i].at + NEAR_MS, b)]);
    }
    return parts;
}

// The local days that touch the range: [{ day, lo, hi }]
function daysOf(db, from, to) {
    const next = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
    const begin = (d) => Number(startOfDay(d, zoneOn(db, d)));
    const days = [];
    for (let day = todayIn(hubTz(db, new Date(from)), new Date(from)), lo = begin(day); lo < to; day = next(day)) {
        const hi = begin(next(day));
        days.push({ day, lo, hi });
        lo = hi;
    }
    return days;
}

// { agents, projects, kinds, days }, each a list of { agent | project | kind | day, ms, helper_ms, steps, unknown }, the most time first and the
// days in order. project: a slug.
function totals(db, { from, to, agent, project }) {
    const groups = { agents: new Map(), projects: new Map(), kinds: new Map(), days: new Map() };
    const put = (group, key, head, r, pair) => {
        if (!groups[group].has(key)) groups[group].set(key, { head, steps: 0, unknown: 0, pairs: new Map() });
        const g = groups[group].get(key);
        g.steps += 1;
        if (r.ms === null) { g.unknown += 1; return; }
        const who = `${r.helper} ${r.agent}`;
        if (!g.pairs.has(who)) g.pairs.set(who, []);
        g.pairs.get(who).push(pair);
    };
    const days = daysOf(db, from, to);
    let first = 0;
    for (const r of rows(db, from, to, { agent, project })) {
        const a = Math.max(r.start_at, from);
        const b = Math.min(r.end_at, to);
        put('agents', r.agent, { agent: r.agent }, r, [a, b]);
        put('projects', r.slug, { project: projectOf(r) }, r, [a, b]);
        put('kinds', r.kind, { kind: r.kind }, r, [a, b]);
        while (first < days.length - 1 && days[first].hi <= a) first += 1; // the rows come by their start
        for (let i = first; i < days.length && (i === first || days[i].lo < b); i++) put('days', days[i].day, { day: days[i].day }, r, [Math.max(a, days[i].lo), Math.min(b, days[i].hi)]);
    }
    const list = (group) => [...groups[group].values()].map((g) => {
        const time = (helper) => [...g.pairs].filter(([who]) => who.startsWith(helper)).reduce((n, [, pairs]) => n + union(pairs), 0);
        return { ...g.head, ms: time('0 '), helper_ms: time('1 '), steps: g.steps, unknown: g.unknown };
    });
    const most = (x, y) => (y.ms + y.helper_ms) - (x.ms + x.helper_ms) || y.steps - x.steps;
    return { agents: list('agents').sort(most), projects: list('projects').sort(most), kinds: list('kinds').sort(most), days: list('days') };
}

// The stretches that touch the range, whole ones (up to a day beyond it), by their start:
// { agent, project (or null), start, end, ms (time with a step in hand), steps, present, named, share }
// share: how much of it, 0 to 1, lies within NEAR_MS after a message.
function stretches(db, { from, to }) {
    const open = new Map();
    const all = [];
    for (const r of rows(db, from - DAY_MS, to + DAY_MS)) {
        const key = JSON.stringify([r.agent, r.slug]);
        let s = open.get(key);
        if (!s || r.start_at - s.end > PAUSE_MS) {
            s = { agent: r.agent, project: projectOf(r), start: r.start_at, end: r.end_at, pairs: [] };
            open.set(key, s);
            all.push(s);
        }
        s.end = Math.max(s.end, r.end_at);
        s.pairs.push([r.start_at, r.end_at]);
    }
    const asked = all.filter((s) => s.start < to && s.end >= from);
    const wrote = db.prepare(`SELECT w.at, p.slug FROM work_presence w LEFT JOIN projects p ON p.id = w.project_id WHERE w.agent = ? AND w.at >= ? AND w.at <= ? ORDER BY w.at`);
    return asked.map(({ pairs, ...s }) => {
        const near = wrote.all(s.agent, s.start - NEAR_MS, s.end);
        const covered = union(near.map((m) => [Math.max(m.at, s.start), Math.min(m.at + NEAR_MS, s.end)]));
        const share = s.end > s.start ? Math.round((covered / (s.end - s.start)) * 100) / 100 : Number(near.length > 0);
        return { ...s, ms: union(pairs), steps: pairs.length, present: near.length > 0, named: Boolean(s.project) && near.some((m) => m.slug === s.project.slug), share };
    });
}

// When what an agent does now began: back from its last sign to the first pause of more than PAUSE_MS, but not before `floor`. `others`: times of
// what it did that is no step of its own, like changes in the hub. null without any sign.
function goingSince(db, agent, now, { others = [], floor = -Infinity } = {}) {
    const steps = db.prepare('SELECT start_at AS a, COALESCE(end_at, start_at) AS b FROM work_signals WHERE agent = ? AND start_at <= ? ORDER BY start_at DESC').iterate(agent, now);
    const marks = others.filter((t) => t <= now).sort((x, y) => y - x);
    let since = null;
    const goesOn = (a, b) => {
        if (since !== null && since - b > PAUSE_MS) return false;
        since = since === null ? a : Math.min(since, a);
        return since > floor;
    };
    for (const { a, b } of steps) {
        while (marks.length && marks[0] >= a) { const t = marks.shift(); if (!goesOn(t, t)) return Math.max(since, floor); }
        if (!goesOn(a, b)) return Math.max(since, floor);
    }
    for (const t of marks) if (!goesOn(t, t)) break;
    return since === null ? null : Math.max(since, floor);
}

module.exports = { goingSince, steps: rows, totals, stretches, messages, withAtit, daysOf, union, LONGEST_MS, PAUSE_MS, NEAR_MS };
