// What the live screens show, worked out from the audit log and the agent tasks each time it is asked for. Nothing is stored.
//
// EVENTS   one per agent call: a read, or a change. A change is recorded twice (the call, and the row that names the record), so for changes the
//          second one counts. Changes made in the dashboard belong to the admin, who is never "working" but does show in the timeline.
// AGENTS   working: did something in the last WORKING_MS, or wrote about its claimed task in the last QUIET_MS (code is written outside the hub,
//          so an agent on a task can be silent here for a while). The task is the one it claimed; without one the card goes by what it touches.
// NEEDS    tasks that wait for the admin (proposed, blocked). `fresh` for the first FRESH_MS: only those take over the screen.
// PRIVACY  decided here, before anything is sent. A screen without `personal` gets no name and no domain of a personal record, one without
//          `titles` gets no names at all, and notes need both `notes` and `titles`. A connector counts as personal when its switch says so.
//          An agent that is switched off is left out of everything, except that a task of its own that waits for the admin still shows.
const { attach } = require('./activityItems');
const screens = require('./liveScreens');
const { headline, toolNow, doing, REC, ANY_TOOL } = require('./liveHeadline');
const { hubTz } = require('./lib/tz');

const WINDOW_MS = 60 * 60 * 1000;
const WORKING_MS = 10 * 60 * 1000;
const QUIET_MS = 45 * 60 * 1000;
const TASK_MS = 12 * 60 * 60 * 1000; // a claim older than this without a word is not what an agent is doing now
const DONE_MS = 3 * 60 * 1000; // a finished agent says so this long, then makes room
const MOVED_ON_MS = 90 * 1000; // what it does this soon after finishing still belongs to it: the note in the log, the last look
const FRESH_MS = 30 * 60 * 1000;
const ROWS_MAX = 3000;
const NOTE_MAX = 170;

// Everything that is not here is work: projects, papers, machines, tasks, portfolio, connectors and the hub itself.
const PERSONAL = new Set(['deadlines', 'trips', 'flights', 'places', 'lifelog', 'preferences', 'wardrobe', 'vehicles', 'entities', 'notes', 'digests']);
const NOUN = { projects: 'project', papers: 'paper', machines: 'machine', agent_tasks: 'task', portfolio: 'portfolio entry', deadlines: 'deadline', trips: 'trip', flights: 'flight', places: 'place', lifelog: 'lifelog', preferences: 'preference', wardrobe: 'wardrobe', vehicles: 'vehicle', entities: 'person or thing', notes: 'note', digests: 'digest', screens: 'screen', links: 'link', hub: 'hub', connector: 'connected tool' };
const PLURAL = { projects: 'projects', papers: 'papers', machines: 'machines', agent_tasks: 'tasks', portfolio: 'the portfolio', deadlines: 'deadlines', trips: 'trips', flights: 'flights', places: 'places', lifelog: 'the lifelog', preferences: 'preferences', wardrobe: 'the wardrobe', vehicles: 'vehicles', entities: 'people and things', notes: 'notes', digests: 'digests', screens: 'the screens', links: 'links', hub: 'the hub' };
const DOMAIN_OF_TOOL = { paper_files: 'papers', hub_search: 'hub', hub_overview: 'hub', hub_briefing: 'hub' };
const DOMAIN_OF_ACTION = [[/^project/, 'projects'], [/^(paper|publication)/, 'papers'], [/^agent_task_/, 'agent_tasks'], [/^wardrobe_/, 'wardrobe'], [/^vehicle_/, 'vehicles'], [/^(portfolio|award)/, 'portfolio'], [/^machine_/, 'machines'], [/^deadline_/, 'deadlines'], [/^trip_/, 'trips'], [/^flight_/, 'flights'], [/^place_/, 'places'], [/^lifelog_/, 'lifelog'], [/^preference_/, 'preferences'], [/^entity_/, 'entities'], [/^note_/, 'notes'], [/^digest_/, 'digests'], [/^link_/, 'links'], [/^screen_/, 'screens']];
const VERBS = [[/_(created|added)$/, 'Added'], [/_(noted|logged)$/, 'Noted on'], [/_claimed$/, 'Started'], [/_done$/, 'Finished'], [/_blocked$/, 'Paused'], [/_approved$/, 'Approved'], [/_(deleted|removed|trashed|cancelled)$/, 'Removed'], [/_(filed|suggested)$/, 'Suggested'], [/_(accepted)$/, 'Accepted'], [/_shown$/, 'Showed'], [/_cleared$/, 'Took down']];

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const domainOfItem = (item) => (item.domain === 'outfit' ? 'wardrobe' : item.domain);

// Which tool actions change something, from the tools themselves
let writes = null;
function isWrite(d, db) {
    if (!writes) {
        writes = new Set();
        for (const def of require('./mcp/registry').TOOLS) for (const [name, a] of Object.entries(def.actions || {})) if (a.write || a.audit) writes.add(`${def.tool || def.domain}.${name}`);
    }
    if (!d.connector) return writes.has(`${d.tool}.${d.action}`);
    const r = db.prepare(`SELECT t.access FROM connector_tools t JOIN connectors c ON c.id = t.connector_id WHERE c.name = ? AND ? = c.prefix || '_' || t.name`).get(d.connector, d.tool);
    return Boolean(r) && r.access === 'write';
}

// What was written: the log entry of a project or paper, or the words that came with a step of a task.
const LOG_VERB = { shipped: 'Shipped in', decision: 'Decided in', blocker: 'Stuck in', note: 'Noted in' };
function writtenIn(db, e) {
    const d = e.detail || {};
    if (e.action === 'project_logged' || e.action === 'paper_logged') return db.prepare(`SELECT type, text FROM ${e.action === 'paper_logged' ? 'paper_log' : 'project_log'} WHERE id = ?`).get(d.entry_id ?? null) || null;
    // The step is stored just before its audit row
    if (/^agent_task_/.test(e.action) && d.id) return db.prepare('SELECT text FROM agent_task_log WHERE task_id = ? AND actor = ? AND text IS NOT NULL AND at BETWEEN ? AND ? ORDER BY id DESC LIMIT 1').get(d.id, e.actor, new Date(Date.parse(e.at) - 3000).toISOString(), e.at) || null;
    return null;
}

// gitea_pull_request_read -> "pull request read", HassTurnOn -> "hass turn on"
const toolWords = (tool, prefix) => clip(String(tool || '').replace(new RegExp(`^${prefix}_`), '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_+/g, ' ').toLowerCase(), 50) || null;

// Rows -> events, oldest first, with everything the screen may not show already gone.
function eventsOf(db, rows, may) {
    const out = [];
    const connectors = new Map(db.prepare('SELECT name, title, prefix, personal FROM connectors').all().map((c) => [c.name, c]));
    for (const e of attach(db, rows)) {
        const d = e.detail || {};
        const call = e.action === 'mcp_call';
        const admin = e.actor === 'admin';
        if (call ? d.ok !== true : !(admin || d.key_id != null)) continue;
        if (/^(login|logout|key_|oauth_|backup_|webhook_|setting|domain_|connector_|live_|search_)/.test(e.action)) continue;
        const change = !call || isWrite(d, db);
        if (call && change && !d.connector) continue; // its own row says which record it was
        const item = e.item || (e.action === 'link_created' ? e.from : null);
        const domain = call && d.connector ? 'connector' : item ? domainOfItem(item) : call ? DOMAIN_OF_TOOL[d.tool] || d.tool : (DOMAIN_OF_ACTION.find(([re]) => re.test(e.action)) || [])[1] || 'hub';
        const connector = domain === 'connector' ? connectors.get(d.connector) : null;
        const hidden = (PERSONAL.has(domain) || (domain === 'connector' && !(connector && connector.personal === 0))) && !may.personal; // one that is gone: unknown, so personal
        const base = { id: e.id, at: Date.parse(e.at), key: admin ? 'admin' : e.actor, change };
        if (hidden) { out.push({ ...base, area: 'personal', verb: change ? 'Changed' : 'Read', what: 'something personal' }); continue; }
        const title = item && may.titles ? clip(item.title, 90) : null;
        let verb = change ? (VERBS.find(([re]) => re.test(e.action)) || [null, 'Changed'])[1] : 'Read';
        let what = item ? `the ${NOUN[domain] || 'record'}` : null;
        if (domain === 'connector') { verb = 'Used'; what = !may.titles ? ANY_TOOL : clip((connector && connector.title && connector.title !== connector.name && connector.title) || screens.plain(d.connector), 30); } else if (domain === 'hub') { verb = /search/.test(d.tool || '') ? 'Searched' : change ? 'Changed' : 'Looked at'; what = 'the hub'; } else if (!item) { if (change) what = `a ${NOUN[domain] || 'record'}`; else { verb = 'Looked through'; what = PLURAL[domain] || 'the hub'; } } else if (!title) what = `a ${NOUN[domain] || 'record'}`;
        if (domain === 'screens' && change) what = 'something on the screens';
        const written = change && !d.connector ? writtenIn(db, e) : null;
        if (written && LOG_VERB[written.type]) verb = LOG_VERB[written.type];
        out.push({ ...base, area: domain, verb, what, title, text: written && may.notes ? clip(written.text, NOTE_MAX) : null, how: connector && may.titles ? toolWords(d.tool, connector.prefix) : null, doing: connector && may.titles ? doing(toolWords(d.tool, connector.prefix) || 'tool') : null, [REC]: item ? `${item.domain}:${item.id}` : null });
    }
    return out.sort((a, b) => a.at - b.at || a.id - b.id);
}

const taskShape = (r, may) => ({ id: r.id, title: may.titles ? clip(r.title, 110) : null, project: may.titles ? r.project : null });
const TASKS = 'SELECT t.id, t.title, t.status, t.claimed_by, t.claimed_at, t.created_by, t.created_at, t.updated_at, p.title AS project FROM agent_tasks t LEFT JOIN projects p ON p.id = t.project_id';

// Bars of the timeline: work with no pause longer than WORKING_MS. Named after the task of that time, else after what was touched most.
function barsOf(db, events, key, may, now) {
    const bars = [];
    for (const e of events) {
        const last = bars[bars.length - 1];
        if (last && e.at - last.to <= WORKING_MS) { last.to = e.at; last.events.push(e); } else bars.push({ from: e.at, to: e.at, events: [e] });
    }
    return bars.map(({ from, to, events: own }) => {
        let title = null;
        if (may.titles) {
            const t = key !== 'admin' && db.prepare(`SELECT t.title FROM agent_task_log l JOIN agent_tasks t ON t.id = l.task_id WHERE l.actor = ? AND l.at BETWEEN ? AND ? AND l.status != 'proposed' ORDER BY l.id DESC LIMIT 1`).get(key, new Date(from - 1000).toISOString(), new Date(to + 1000).toISOString());
            const count = new Map();
            for (const e of own) { const n = e.title || (e.area === 'connector' && e.what); if (n) count.set(n, (count.get(n) || 0) + (e.change ? 3 : 1)); }
            title = t ? clip(t.title, 80) : [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
        }
        return { from, to, on: now - to <= WORKING_MS, title };
    });
}

const read = (db, since) => db.prepare('SELECT id, at, actor, action, detail FROM audit_log WHERE at >= ? ORDER BY id DESC LIMIT ?').all(new Date(since).toISOString(), ROWS_MAX).reverse()
    .map((r) => { let detail = null; try { detail = r.detail ? JSON.parse(r.detail) : null; } catch (err) { detail = null; } return { ...r, detail }; });

function dayStart(db, now) {
    const tz = hubTz(db, now);
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(now).map((x) => [x.type, Number(x.value)]));
    return { tz, start: now - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 };
}

function build(db, screen, now = Date.now()) {
    const may = { titles: screen.titles, personal: screen.personal, notes: screen.notes && screen.titles };
    const { tz, start } = dayStart(db, now);
    const off = new Set(screens.agents(db).filter((a) => !a.shown).map((a) => a.key));
    const today = eventsOf(db, read(db, Math.min(start, now - WINDOW_MS)), may).filter((e) => !off.has(e.key));
    const hour = today.filter((e) => e.at >= now - WINDOW_MS);
    const keys = [...new Set(today.filter((e) => e.key !== 'admin').map((e) => e.key))];
    const known = screens.agentsFor(db, keys);
    const who = (key) => (key === 'admin' ? { name: 'You', colour: -1 } : { name: known.get(key).name, colour: known.get(key).colour });

    const lanes = [...new Set(hour.map((e) => e.key))].map((key) => {
        const own = hour.filter((e) => e.key === key);
        return { key, ...who(key), last: own[own.length - 1].at, bars: barsOf(db, own, key, may, now), dots: own.map((e) => ({ id: e.id, at: e.at, change: e.change })) };
    }).sort((a, b) => (a.key === 'admin') - (b.key === 'admin') || a.colour - b.colour || (a.key < b.key ? -1 : 1)); // fixed places: nothing jumps when somebody does something

    const working = lanes.filter((l) => l.key !== 'admin').flatMap((l) => {
        const row = db.prepare(`${TASKS} WHERE t.claimed_by = ? AND t.status = 'claimed' AND t.updated_at >= ? ORDER BY t.updated_at DESC LIMIT 1`).get(l.key, new Date(now - TASK_MS).toISOString());
        if (now - l.last > WORKING_MS && !(row && now - Date.parse(row.updated_at) <= QUIET_MS)) return [];
        const bar = l.bars[l.bars.length - 1];
        const from = bar.from;
        const own = hour.filter((e) => e.key === l.key && e.at >= from);
        // Without a task: what it finished just now, or else what it has been touching since
        const done = !row && db.prepare(`SELECT l.at, t.title, p.title AS project FROM agent_task_log l JOIN agent_tasks t ON t.id = l.task_id LEFT JOIN projects p ON p.id = t.project_id WHERE l.actor = ? AND l.status = 'done' AND l.at >= ? ORDER BY l.id DESC LIMIT 1`).get(l.key, new Date(from - 3000).toISOString());
        const since = done && own.filter((e) => e.at > Date.parse(done.at) + MOVED_ON_MS);
        const finished = Boolean(done) && !since.length;
        if (finished && now - l.last > DONE_MS) { bar.on = false; return []; }
        bar.on = true;
        const head = row ? null : finished ? { title: may.titles ? `Finished: ${clip(done.title, 100)}` : 'Finished its task', sub: (may.titles && done.project) || '' } : headline(since && since.length ? since : own);
        const note = row && may.notes && db.prepare('SELECT at, text FROM agent_task_log WHERE task_id = ? AND actor = ? AND text IS NOT NULL ORDER BY id DESC LIMIT 1').get(row.id, l.key);
        // The newest thing it wrote, on its task or in the log of a project or paper
        const wrote = [...own].reverse().find((e) => e.text);
        const newest = wrote && !(note && Date.parse(note.at) >= wrote.at - 3000) ? { at: wrote.at, text: wrote.text } : note ? { at: Date.parse(note.at), text: clip(note.text, NOTE_MAX) } : null;
        return [{
            key: l.key, name: l.name, colour: l.colour, since: row ? Math.min(Date.parse(row.claimed_at), from) : from,
            task: row ? taskShape(row, may) : null, head, tool: finished ? null : toolNow(own, now), note: newest,
            reads: own.filter((e) => !e.change).length, changes: own.filter((e) => e.change).length, areas: new Set(own.map((e) => e.area)).size,
            recent: own.slice(-8).reverse(),
        }];
    }).sort((a, b) => a.since - b.since);

    const needs = db.prepare(`${TASKS} WHERE t.status IN ('proposed', 'blocked') ORDER BY t.updated_at DESC LIMIT 20`).all().map((r) => {
        const at = Date.parse(r.updated_at);
        const by = r.status === 'blocked' ? r.claimed_by : r.created_by;
        const reason = r.status === 'blocked' && may.notes ? db.prepare(`SELECT text FROM agent_task_log WHERE task_id = ? AND status = 'blocked' AND text IS NOT NULL ORDER BY id DESC LIMIT 1`).get(r.id) : null;
        return { ...taskShape(r, may), kind: r.status, by: !by ? null : by === 'admin' ? 'You' : known.get(by)?.name || screens.agentsFor(db, [by]).get(by).name, at, fresh: now - at <= FRESH_MS, note: reason ? clip(reason.text, NOTE_MAX) : null };
    });

    const inDay = today.filter((e) => e.at >= start);
    const done = db.prepare(`SELECT COUNT(DISTINCT task_id) AS n FROM agent_task_log WHERE status = 'done' AND at >= ? AND actor NOT IN (SELECT key_name FROM live_agents WHERE shown = 0)`).get(new Date(start).toISOString()).n;
    return {
        now, tz, rev: today.length ? today[today.length - 1].id : 0, window: WINDOW_MS, screen: { name: screen.name },
        working, needs, lanes,
        feed: hour.slice(-6).reverse().map((e) => ({ ...e, ...who(e.key) })),
        day: { start, done, changes: inDay.filter((e) => e.change).length, agents: new Set(inDay.filter((e) => e.key !== 'admin').map((e) => e.key)).size, last: today.length ? today[today.length - 1].at : null,
            lanes: keys.map((key) => ({ key, ...who(key), bars: barsOf(db, inDay.filter((e) => e.key === key), key, { titles: false }, now).map(({ from, to }) => ({ from, to })) })).filter((l) => l.bars.length) },
    };
}

// Screens are looked after every second, so an answer is kept while nothing was recorded, for at most CACHE_MS (the minutes on it move on).
// peek gives the kept answer itself: a different object means there is something new to send.
const CACHE_MS = 20 * 1000;
const cache = new Map();
function peek(db, screen, now = Date.now()) {
    const mark = db.prepare('SELECT (SELECT MAX(id) FROM audit_log) AS a, (SELECT MAX(id) FROM agent_task_log) AS l, (SELECT MAX(updated_at) FROM agent_tasks) AS t, (SELECT json_group_array(json_array(key_name, label, shown)) FROM live_agents) AS n, (SELECT json_group_array(json_array(name, title, personal)) FROM connectors) AS c').get();
    const kind = `${+screen.titles}${+screen.notes}${+screen.personal}`;
    const stamp = JSON.stringify(mark);
    let kept = cache.get(kind);
    if (!kept || kept.stamp !== stamp || now - kept.at > CACHE_MS || now < kept.at) { kept = { stamp, at: now, data: build(db, screen, now) }; cache.set(kind, kept); }
    return kept;
}
const present = (kept, screen, now = Date.now(), shows = []) => ({ ...kept.data, now, shows, screen: { name: screen.name, sees: `${+screen.titles}${+screen.notes}${+screen.personal}`, approve: screen.approve, pin: screen.pin, locked: screen.locked } });
const current = (db, screen, now = Date.now(), visible = false) => present(peek(db, screen, now), screen, now, require('./liveShows').forScreen(db, screen, visible, now));

// One agent, opened by a tap on its tile: the task it is on, what it wrote and everything it did in the last hour. The same switches as
// the screen's other data: without titles no words at all, the task's description only with "what agents write", personal things nameless.
const BRIEF_MAX = 1500;
const WROTE_MAX = 700;
function detail(db, screen, key, now = Date.now()) {
    const data = build(db, screen, now);
    const lane = data.lanes.find((l) => l.key === key && key !== 'admin');
    if (!lane) return null;
    const may = { titles: screen.titles, personal: screen.personal, notes: screen.notes && screen.titles };
    const own = eventsOf(db, read(db, now - WINDOW_MS), may).filter((e) => e.key === key);
    const working = data.working.find((w) => w.key === key);
    const task = working && working.task;
    const row = task && db.prepare('SELECT brief FROM agent_tasks WHERE id = ?').get(task.id);
    const wrote = !may.notes ? [] : [
        ...(task ? db.prepare('SELECT at, text FROM agent_task_log WHERE task_id = ? AND actor = ? AND text IS NOT NULL ORDER BY id DESC LIMIT 6').all(task.id, key).map((n) => ({ at: Date.parse(n.at), text: n.text })) : []),
        ...own.filter((e) => e.text).map((e) => ({ at: e.at, text: e.text })),
    ].sort((a, b) => b.at - a.at).filter((n, i, all) => !i || Math.abs(all[i - 1].at - n.at) > 3000).slice(0, 6).map((n) => ({ at: n.at, text: clip(n.text, WROTE_MAX) }));
    return {
        key, name: lane.name, colour: lane.colour, since: working ? working.since : null,
        task, head: working ? working.head : null,
        brief: may.notes && row && row.brief ? String(row.brief).slice(0, BRIEF_MAX) : null,
        wrote, reads: own.filter((e) => !e.change).length, changes: own.filter((e) => e.change).length,
        events: own.slice(-40).reverse(),
    };
}

module.exports = { detail, build, current, peek, present, WINDOW_MS, WORKING_MS, FRESH_MS, PERSONAL };
