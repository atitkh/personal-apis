// Work Atit was part of as lifelog episodes, filed as derived ones. The setting lifelog_from_work turns it off.
// PART   of a stretch (services/work.js), the time within NEAR_MS after a message Atit wrote to that agent. A message about another project does
//        not count, one without a project does. What an agent goes on doing alone is not Atit's day.
// BLOCK  parts of one project with pauses of at most PAUSE_MS, whichever agents took part. Filed once it is over.
// Commits are not used: agents commit under Atit's name, so nothing stored tells the two apart.
const { hubTz, todayIn } = require('./lib/tz');
const lifelog = require('./lifelog');
const links = require('./links');
const liveScreens = require('./liveScreens');
const settings = require('./settings');
const work = require('./work');

const { PAUSE_MS, NEAR_MS } = work;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BACK_MS = 2 * DAY;
const EVERY_MS = 3 * MIN;
const SHORTEST_MS = 5 * MIN;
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

// The blocks that begin from `from` up to `to`, by project: [{ project, start, end, ms, agents }]
function blocks(db, from, to) {
    const wrote = db.prepare(`SELECT w.at FROM work_presence w LEFT JOIN projects p ON p.id = w.project_id
        WHERE w.agent = @agent AND w.at >= @lo AND w.at <= @hi AND (p.slug IS NULL OR p.slug = @slug)`);
    const parts = new Map();
    // A day more on both sides: a block that began before `from` is not a new one, and one that goes on after `to` is whole
    for (const s of work.stretches(db, { from: from - DAY, to: to + DAY })) {
        if (!s.project) continue;
        const { slug } = s.project;
        if (!parts.has(slug)) parts.set(slug, []);
        for (const { at } of wrote.all({ agent: s.agent, slug, lo: s.start - NEAR_MS, hi: s.end })) {
            parts.get(slug).push({ project: s.project, agent: s.agent, start: Math.max(at, s.start), end: Math.min(at + NEAR_MS, s.end) });
        }
    }
    const all = [];
    for (const list of parts.values()) {
        let b = null;
        for (const p of list.sort((x, y) => x.start - y.start)) {
            if (!b || p.start - b.end > PAUSE_MS) all.push(b = { project: p.project, start: p.start, end: p.end, pairs: [], agents: new Set() });
            b.end = Math.max(b.end, p.end);
            b.pairs.push([p.start, p.end]);
            b.agents.add(p.agent);
        }
    }
    return all.filter((b) => b.start >= from && b.start < to).map(({ pairs, agents, ...b }) => ({ ...b, ms: work.union(pairs), agents: [...agents] }))
        .filter((b) => b.ms >= SHORTEST_MS);
}

// The nightly job has this project on that local day
const nightly = (db, slug, date) => db.prepare(`SELECT 1 FROM lifelog_episodes e, projects p
    WHERE p.slug = @slug AND e.local_date = @date AND e.kind = 'work' AND e.status = 'active' AND e.source = 'derived'
      AND substr(e.detail, 1, length(@auto)) = @auto AND substr(e.detail, 1, length(@mark)) != @mark
      AND (e.title IN ('Working on ' || p.title, 'Worked on ' || p.title) OR EXISTS (SELECT 1 FROM links l
        WHERE l.rel = 'during' AND l.to_domain = 'lifelog' AND l.to_id = CAST(e.id AS TEXT)
          AND ((l.from_domain = 'projects' AND l.from_id = p.slug) OR (l.from_domain = 'entities' AND l.from_id = CAST(p.entity_id AS TEXT)))))
    LIMIT 1`).get({ slug, date, auto: AUTO, mark: MARK }) !== undefined;

// What the lifelog should have for the blocks that begin in the range: [{ key, project, start, end, over, fields }]
function planFor(db, from, to, now = Date.now()) {
    const names = new Map(liveScreens.agents(db).map((a) => [a.key, a.name]));
    const seen = db.prepare(`SELECT s.agent, s.kind, COALESCE(SUM(s.ms), 0) AS ms, COUNT(*) AS n, SUM(s.end_at IS NULL) AS open
        FROM work_signals s JOIN projects p ON p.id = s.project_id
        WHERE p.slug = @slug AND s.start_at >= @start AND s.start_at <= @end GROUP BY s.agent, s.kind ORDER BY ms DESC, n DESC`);
    const plan = [];
    for (const { project, start, end, ms, agents } of blocks(db, from, to)) {
        const at = new Date(start);
        if (nightly(db, project.slug, todayIn(hubTz(db, at), at))) continue;
        const steps = seen.all({ slug: project.slug, start, end }).filter((s) => agents.includes(s.agent));
        const kinds = [...new Set(steps.map((s) => s.kind))].slice(0, 3);
        const key = `${project.slug} ${iso(start).slice(0, 16)}Z`;
        const who = words(agents.map((a) => names.get(a) || liveScreens.plain(a)).sort());
        plan.push({
            key, project: project.slug, start, end,
            over: now - end > PAUSE_MS && !steps.some((s) => s.open), // a step in hand can still make it longer
            fields: {
                kind: 'work', title: `Worked on ${project.title} with ${who}`.slice(0, 120), start_at: iso(start), end_at: iso(end),
                detail: `${MARK}${key}). ${lasted(ms)}${kinds.length ? `, mostly ${words(kinds)}` : ''}.`, confidence: 0.8,
            },
        });
    }
    return plan;
}

// Somebody else has a revision on it: it is theirs now.
const touched = (db, id) => db.prepare('SELECT 1 FROM lifelog_episode_revisions WHERE episode_id = ? AND actor != ?').get(id, ACTOR) !== undefined;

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
        const there = db.prepare('SELECT 1 FROM lifelog_episodes WHERE id = ?');
        const beside = db.prepare('SELECT episode_id AS id FROM work_episodes WHERE project = @project AND start_at <= @end AND end_at >= @start');
        const his = (id) => !there.get(id) || touched(db, id); // deleted or edited
        for (const { key, project, start, end, over, fields } of plan) {
            if (!over) { out.waiting += 1; continue; }
            const row = filed.get(key);
            if (row && his(row.id)) continue;
            const input = { ...fields, source: 'derived', status: 'active', note: 'work' };
            if (!row) {
                if (beside.all({ project, start, end }).some((r) => his(r.id))) continue; // the same work, begun at another minute
                const made = lifelog.createEpisode(db, input, ACTOR, at);
                db.prepare('INSERT INTO work_episodes (key, episode_id, project, start_at, end_at) VALUES (?, ?, ?, ?, ?)').run(key, made.id, project, start, end);
                links.add(db, { from: { domain: 'projects', id: project }, to: { domain: 'lifelog', id: made.id }, rel: 'during' }, ACTOR);
                out.created += 1;
            } else if (lifelog.updateEpisode(db, row.id, input, ACTOR, at).status === 'updated') {
                db.prepare('UPDATE work_episodes SET end_at = ? WHERE key = ?').run(end, key);
                out.changed += 1;
            }
        }
        // What the signals no longer give. A project that was deleted takes nothing with it
        const keys = new Set(plan.map((p) => p.key));
        const mine = db.prepare(`SELECT e.id, w.key FROM work_episodes w JOIN lifelog_episodes e ON e.id = w.episode_id JOIN projects p ON p.slug = w.project
            WHERE e.status = 'active' AND w.start_at >= ? AND w.start_at < ?`).all(since, to);
        for (const e of mine) {
            if (keys.has(e.key) || touched(db, e.id)) continue;
            lifelog.updateEpisode(db, e.id, { status: 'cancelled', note: 'work' }, ACTOR, at);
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
            (SELECT MAX(id) FROM work_presence) AS c`).get({ since: now - DAY });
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

function start(getDb) {
    const tick = () => { try { run(getDb()); } catch (err) { console.error('work episodes failed:', err.code || err.name); } };
    setInterval(tick, EVERY_MS).unref();
}
const reset = () => { last = null; };

module.exports = { planFor, write, run, forgetRange, start, reset };
