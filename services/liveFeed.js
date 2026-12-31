// What the live screens show, worked out from the audit log and the agent tasks each time it is asked for. Nothing is stored.
//
// EVENTS   one per agent call: a read, or a change. A change is recorded twice (the call, and the row that names the record), so for changes the
//          second one counts. Changes made in the dashboard belong to the admin, who is never "working" but does show in the timeline.
// AGENTS   working: did something in the last WORKING_MS, or wrote about its claimed task in the last QUIET_MS (code is written outside the hub,
//          so an agent on a task can be silent here for a while). The task is the one it claimed; without one the card goes by what it touches.
// QUIET    an agent with a claimed task and no sign for WORKING_MS (the page shows it asleep); it leaves after QUIET_MS.
// THINGS   what the agents touched in the last hour, one row each, with who is on it. A thing goes by an opaque id, never by its record.
// ROOMS    the things again, as boxes: one per project, a row for each thing in it, and a small box without a name for what has no project. The project
//          is the nearest one the thing is part of (graph.partOf); a pull request goes with its task, else with its repo. The project's own record is
//          two rows, Log and Details. An agent stands only on the thing it touched last, and that row is always sent; `more` counts the ones that are not.
// MOVES    the calls of the last seconds, for the faces to walk along. The page skips the ids it has had, so a kept answer does not play them again.
// TOOLS    a call that names no record (a search, a list, a connected tool) is a tool in use, not work on something: it is said, but it is no thing,
//          no block of the day and no height on the path. What it was for is not known, so it is never guessed.
//          A connected tool whose call named its item (services/connectors.js, item_inputs) is work on that item.
// ASIDE    something of another project than the claimed task's, since it was claimed. Only for what has a project (projects, tasks, papers).
// PASSED   one agent goes on with what another just changed (`certain`: with the hub's handoff, on the task itself).
// WORK     what an agent does itself between two calls (services/signals.js, in memory): the step in hand or the last one, and its helpers. It is a sign
//          of life like a call. In the boxes an agent has one row for the folder it works in, and stands there when that is newer than its last call.
//          HELPERS are told apart (an id of their own, never the mark they came with) and each has its own kind, folder and place: the agent's are its own steps
//          only. One is there while a step goes on and HELPER_MS after. An agent that does nothing itself meanwhile is `waiting`, and at work. In the boxes
//          and on the map a helper stands on the agent's row when it is in the same folder, else on a row of its own, also in another project's box.
//          Folders and projects are names and need `titles`; without them only the kind of work is sent.
// MAP      only for a screen whose view is the map: the things of the last hour again, each at its place (services/livePlaces.js), with who stands there and
//          the links of what somebody stands on. Records are where their dot is, the rest is on the ring of its project. What has no place is left out.
// TRANSIT  only for a screen whose view is the lines, and only with titles: what was touched in the last TRANSIT_HALVES half hours in which anything
//          happened, as stations on a line for each project, the first touched first; what has no project is on one line.
// NEEDS    tasks that wait for the admin (proposed, blocked). `fresh` for the first FRESH_MS: only those take over the screen.
// PRIVACY  decided here, before anything is sent. A screen without `personal` gets no name and no domain of a personal record, one without
//          `titles` gets no names at all, and notes need both `notes` and `titles`. A connector counts as personal when its switch says so.
//          Boxes tell what belongs together, so without `titles` there are none: each thing is a small box of its own. "Something personal" never says its
//          project, and no project is reached through a personal record.
//          An agent that is switched off is left out of everything, except that a task of its own that waits for the admin still shows.
const crypto = require('crypto');
const { attach } = require('./activityItems');
const screens = require('./liveScreens');
const graph = require('./graph');
const graphAccess = require('./graphAccess');
const places = require('./livePlaces');
const signals = require('./signals');
const work = require('./work');
const domains = require('./domains');
const { headline, toolNow, doing, REC, THING, ANY_TOOL } = require('./liveHeadline');
const { hubTz, todayIn, startOfDay } = require('./lib/tz');

const WINDOW_MS = 60 * 60 * 1000;
const WORKING_MS = 10 * 60 * 1000;
const QUIET_MS = 45 * 60 * 1000;
const TASK_MS = 12 * 60 * 60 * 1000; // a claim older than this without a word is not what an agent is doing now
const DONE_MS = 3 * 60 * 1000; // a finished agent says so this long, then makes room
const MOVED_ON_MS = 90 * 1000; // what it does this soon after finishing still belongs to it: the note in the log, the last look
const FRESH_MS = 30 * 60 * 1000;
const PASS_MS = 5 * 60 * 1000; // how long an agent is said to have picked something up
const TOGETHER_MS = 3 * 60 * 1000; // both did something to it this recently: they are on it together
const THINGS_MAX = 6;
const ROOMS_MAX = 6;
const ROOM_ITEMS_MAX = 6;
const MOVES_MS = 5 * 1000; // longer than a screen goes without an answer, also one that asks instead of listening
const MOVES_MAX = 60;
const FOLDER_MS = 3 * 60 * 1000; // a folder row stays this long after the last step in it
const MAP_ITEMS_MAX = 40;
const MAP_LINKS_MAX = 12; // of one item
const HALF_MS = 30 * 60 * 1000;
const TRANSIT_HALVES = 4; // a station leaves after this many half hours in which anything happened: a night does not empty the map
const LINES_MAX = 5;
const STATIONS_MAX = 35;
const TRANSIT_ROWS = 80; // looked up at most: some have no station
const HELPER_MS = 60 * 1000; // a helper that thinks between two steps is still there: it would leave its row and come back
const HELPERS_MAX = 4; // of one agent, the count says the rest
const WAIT_MS = 60 * 1000; // an agent that did nothing itself for this long waits for its helpers
const BLOCKS_MAX = 4;
const ROWS_MAX = 3000;
const NOTE_MAX = 170;

// Everything that is not here is work: projects, papers, machines, tasks, portfolio, connectors and the hub itself.
const PERSONAL = new Set(['deadlines', 'trips', 'flights', 'places', 'lifelog', 'preferences', 'wardrobe', 'vehicles', 'entities', 'notes', 'digests']);
const NO_THING = new Set(['hub', 'screens', 'links']);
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

// The same thing gets the same id until the hub restarts, and the id says nothing about which record it is
const SALT = crypto.randomBytes(16);
const opaque = (s) => crypto.createHmac('sha256', SALT).update(s).digest('hex').slice(0, 10);
const ABOUT = Symbol('about'); // the project { id, title } of what a connected tool was used on, or {}
const PLACE = Symbol('place'); // where it goes in the boxes, see placeOf; only with titles
const upper = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// The row of an event in the boxes: its `key`, the `name` it has inside the box of `project`, and `rec`, the record that says which project that is
const LOG_ACTIONS = new Set(['note', 'log', 'activity']);
function placeOf(e, item, about) {
    const project = item ? item.domain === 'projects' && item.id : about && !about.number && about.project && about.project.slug;
    if (project) {
        const name = e.action === 'project_logged' || (e.action === 'mcp_call' && e.detail.tool === 'projects' && LOG_ACTIONS.has(e.detail.action)) ? 'Log' : 'Details';
        return { key: `projects:${project}#${name}`, name, project };
    }
    if (item) return { key: `${item.domain}:${item.id}`, rec: { domain: item.domain, id: item.id } };
    if (!about) return null;
    const where = about.project ? `, ${about.project.title}` : null;
    return { key: `about:${about.key}`, name: where && about.title.endsWith(where) ? clip(about.title.slice(0, -where.length), 90) : null, project: about.project ? about.project.slug : null, rec: about.task ? { domain: 'agent_tasks', id: about.task } : null };
}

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
        const about = (d.connector && may.titles && e.about) || null; // without its name it is a tool in use
        const item = d.connector ? null : e.item || (e.action === 'link_created' ? e.from : null);
        const domain = call && d.connector ? 'connector' : item ? domainOfItem(item) : call ? DOMAIN_OF_TOOL[d.tool] || d.tool : (DOMAIN_OF_ACTION.find(([re]) => re.test(e.action)) || [])[1] || 'hub';
        const connector = domain === 'connector' ? connectors.get(d.connector) : null;
        const hidden = (PERSONAL.has(domain) || (domain === 'connector' && !(connector && connector.personal === 0))) && !may.personal; // one that is gone: unknown, so personal
        const base = { id: e.id, at: Date.parse(e.at), key: admin ? 'admin' : e.actor, change };
        const tool = !item && !about && (!change || domain === 'connector' || NO_THING.has(domain));
        if (hidden) { out.push({ ...base, area: 'personal', verb: change ? 'Changed' : 'Read', what: 'something personal', tool, [THING]: 'personal' }); continue; }
        const title = (item || about) && may.titles ? clip((item || about).title, 90) : null;
        let verb = change ? (VERBS.find(([re]) => re.test(e.action)) || [null, 'Changed'])[1] : 'Read';
        let what = item ? `the ${NOUN[domain] || 'record'}` : null;
        if (domain === 'connector') { if (!title) verb = 'Used'; what = !may.titles ? ANY_TOOL : clip((connector && connector.title && connector.title !== connector.name && connector.title) || screens.plain(d.connector), 30); } else if (domain === 'hub') { verb = /search/.test(d.tool || '') ? 'Searched' : change ? 'Changed' : 'Looked at'; what = 'the hub'; } else if (!item) { if (change) what = `a ${NOUN[domain] || 'record'}`; else { verb = 'Looked through'; what = PLURAL[domain] || 'the hub'; } } else if (!title) what = `a ${NOUN[domain] || 'record'}`;
        if (domain === 'screens' && change) what = 'something on the screens';
        if (call && (d.tool === 'hub_search' || /^(search|find|locate)$/.test(d.action || ''))) base.search = true;
        const written = change && !d.connector ? writtenIn(db, e) : null;
        if (written && LOG_VERB[written.type]) verb = LOG_VERB[written.type];
        out.push({ ...base, area: domain, tool, verb, what, title, text: written && may.notes ? clip(written.text, NOTE_MAX) : null, how: connector && may.titles ? toolWords(d.tool, connector.prefix) : null, via: title && about ? what : null, doing: connector && may.titles && !about ? doing(toolWords(d.tool, connector.prefix) || 'tool') : null, [REC]: item ? `${item.domain}:${item.id}` : null, [ABOUT]: about ? about.project || {} : null, [PLACE]: may.titles ? placeOf(e, item, about) : null, [THING]: item ? `${item.domain}:${item.id}` : about ? (about.project && !about.number ? `projects:${about.project.slug}` : `about:${about.key}`) : `${domain}:${domain === 'connector' ? d.connector : ''}` });
    }
    return out.sort((a, b) => a.at - b.at || a.id - b.id);
}

// Marks what an agent did for another project than its task's. job: { project, from }
function markAside(db, events, job) {
    const other = new Map();
    const of = (rec) => {
        const [domain, id] = rec.split(':');
        if (domain === 'projects' || domain === 'papers') { // these go by slug
            const row = db.prepare(`SELECT id FROM ${domain} WHERE slug = ? COLLATE NOCASE`).get(id);
            if (!row) return false;
            return domain === 'projects' ? row.id !== job.project : !db.prepare('SELECT 1 FROM paper_projects WHERE paper_id = ? AND project_id = ?').get(row.id, job.project);
        }
        if (domain === 'agent_tasks') { const t = db.prepare('SELECT project_id FROM agent_tasks WHERE id = ?').get(id); return Boolean(t && t.project_id) && t.project_id !== job.project; }
        return false; // it has no project of its own: not known, so not said
    };
    for (const e of events) {
        if (e.at >= job.from && e[ABOUT] && e[ABOUT].id && e[ABOUT].id !== job.project) e.aside = true;
        if (!e[REC] || e.at < job.from) continue;
        if (!other.has(e[REC])) other.set(e[REC], of(e[REC]));
        if (other.get(e[REC])) e.aside = true;
    }
}

const taskShape = (r, may) => ({ id: r.id, title: may.titles ? clip(r.title, 110) : null, project: may.titles ? r.project : null });
const TASKS = 'SELECT t.id, t.title, t.status, t.claimed_by, t.claimed_at, t.created_by, t.created_at, t.updated_at, t.project_id, p.title AS project FROM agent_tasks t LEFT JOIN projects p ON p.id = t.project_id';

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

// What was touched, by whom and when, one entry for each `of(event)`. The admin's own changes are left out: he knows.
const onThing = (e) => e.key !== 'admin' && !e.tool && !NO_THING.has(e.area);
function touched(hour, of) {
    const things = new Map();
    hour.forEach((e, order) => {
        if (!onThing(e)) return;
        const key = of(e);
        const t = things.get(key) || { key, thing: e[THING], first: e.at, agents: new Map() };
        const a = t.agents.get(e.key) || { first: e.at, changed: null };
        a.last = e.at;
        if (e.change) a.changed = e.at;
        t.agents.set(e.key, a);
        Object.assign(t, { area: e.area, record: Boolean(e[REC] || e[ABOUT]), place: e[PLACE], name: e.title || (e.area === 'personal' ? 'Something personal' : upper(e.what)), at: e.at, verb: e.verb, change: e.change, order });
        things.set(key, t);
    });
    return [...things.values()];
}

// Who went on with it after whom. known: who had been on what earlier today; coming back is not picking it up.
function passOf(db, t, who, now, known) {
    const on = [...t.agents].sort((a, b) => b[1].last - a[1].last);
    const [to, mine] = on[0];
    const from = on.slice(1).find(([, a]) => a.changed && a.changed <= mine.first && mine.first - a.changed <= WORKING_MS);
    let pass = null;
    // Only on one real record: a whole tool, a list or "something personal" may be two unrelated things
    if (t.record && from && now - mine.first <= PASS_MS && !known.has(`${to} ${t.thing}`)) pass = { from: from[0], to, at: mine.first, certain: false };
    // On a task the hub knows for sure: the last agent left a handoff, and this one claimed it
    if (t.area === 'agent_tasks' && /^\w+:\d+$/.test(t.thing)) {
        const id = Number(t.thing.split(':')[1]);
        // The claim itself is on the task: a note writes a log row with the status 'claimed' too
        const claim = db.prepare("SELECT claimed_by AS actor, claimed_at AS at FROM agent_tasks WHERE id = ? AND status = 'claimed' AND claimed_by != 'admin' AND claimed_at >= ?").get(id, new Date(now - PASS_MS).toISOString());
        const left = claim && db.prepare("SELECT id, actor FROM agent_task_log WHERE task_id = ? AND at <= ? AND text LIKE 'Handoff' || char(10) || '%' ORDER BY id DESC LIMIT 1").get(id, claim.at);
        // Somebody had it in between: then it was not passed from one to the other
        const between = left && db.prepare("SELECT 1 FROM agent_task_log WHERE task_id = ? AND id > ? AND at < ? AND status = 'claimed' AND actor NOT IN (?, 'admin')").get(id, left.id, claim.at, left.actor);
        if (left && left.actor !== claim.actor && !between && who(left.actor, true) && who(claim.actor, true)) pass = { from: left.actor, to: claim.actor, at: Date.parse(claim.at), certain: true };
    }
    return pass && { at: pass.at, certain: pass.certain, from: { key: pass.from, ...who(pass.from) }, to: { key: pass.to, ...who(pass.to) } };
}
const byColour = (a, b) => a.colour - b.colour; // fixed places: two agents taking turns do not swap faces

// The newest first and what several agents are on now before the rest
function thingsOf(db, hour, who, now, known) {
    return touched(hour, (e) => e[THING]).map((t) => {
        const on = [...t.agents].sort((a, b) => b[1].last - a[1].last);
        const near = on.filter(([, a]) => now - a.last <= WORKING_MS);
        return {
            id: opaque(t.thing), name: t.name, verb: t.verb, change: t.change, at: t.at, together: t.record && on.filter(([, a]) => now - a.last <= TOGETHER_MS).length > 1,
            agents: (near.length ? near : on.slice(0, 1)).slice(0, 3).map(([key]) => ({ key, ...who(key) })).sort(byColour),
            pass: passOf(db, t, who, now, known),
        };
    }).sort((a, b) => b.together - a.together || b.at - a.at).slice(0, THINGS_MAX);
}

const over = (e, now) => (e.running ? now : e.at + (e.ms || 0)); // when a step ended

// What an agent is doing: the step that goes on, or else the one that ended last
const latestFirst = (steps, now) => [...steps].sort((a, b) => over(b, now) - over(a, now) || b.at - a.at);
const latest = (steps, now) => latestFirst(steps, now)[0] || null;
// Where somebody works: the same among the steps in a project. One in no known folder does not say.
const workplace = (steps, now) => latestFirst(steps, now).filter((e) => e.project && now - over(e, now) <= FOLDER_MS).map((e) => ({ ...e, end: over(e, now) }))[0] || null;
const stepShape = (e, may, now) => ({ kind: e.kind, folder: may.folders && e.project ? e.folder : null, project: may.folders && e.project ? clip(e.project.title, 60) : null, at: e.running ? e.at : over(e, now), running: e.running });
const helperId = (key, e) => opaque(`helper:${key}:${e.by || ''}`);

// The helpers of one agent that are there now, the one that came last first: that order does not change with every step.
function helpersOf(key, steps, may, now) {
    const by = new Map();
    for (const e of steps) if (e.sub) { const id = helperId(key, e); by.set(id, [...(by.get(id) || []), e]); }
    return [...by].map(([id, own]) => ({ id, key, first: own[own.length - 1], last: latest(own, now), place: may.folders ? workplace(own, now) : null }))
        .filter((h) => now - over(h.last, now) <= HELPER_MS)
        .sort((a, b) => b.first.at - a.first.at || b.first.n - a.first.n);
}

// The own work of the last hour for the timeline: [from, to, whether it goes on]. `work`: when it or a helper was at it at all, short pauses left
// out; `long`: the tests, builds and deploys in it.
const PAUSE_MS = 90 * 1000;
const LONG_KINDS = new Set(['testing', 'building', 'deploying']);
function stretches(steps, now, pause) {
    const out = [];
    for (const e of [...steps].sort((a, b) => a.at - b.at)) {
        const end = over(e, now), last = out[out.length - 1];
        if (last && e.at - last[1] <= pause) last[1] = Math.max(last[1], end); else out.push([e.at, end, false]);
    }
    const last = out[out.length - 1];
    if (last && now - last[1] <= pause / 2) { last[1] = now; last[2] = true; }
    return out;
}
function workBands(key, now) {
    const steps = signals.steps(key, now).filter((e) => over(e, now) >= now - WINDOW_MS);
    return { work: stretches(steps, now, PAUSE_MS), long: stretches(steps.filter((e) => LONG_KINDS.has(e.kind)), now, 10 * 1000) };
}

// The own work of one agent and its helpers, or null when none of them sent anything lately. `alive`: when one of them last did something, now
// while a step goes on. `did`: the same for the agent alone.
function ownWork(key, may, now) {
    const steps = signals.steps(key, now);
    const any = latest(steps, now);
    if (!any || now - over(any, now) > WORKING_MS) return null;
    const mine = steps.filter((e) => !e.sub);
    const last = latest(mine, now);
    const all = helpersOf(key, steps, may, now);
    const helpers = all.slice(0, HELPERS_MAX);
    return {
        steps, helpers, alive: over(any, now), from: any.at, did: last ? over(last, now) : 0,
        place: may.folders ? workplace(mine, now) : null,
        shown: {
            ...(last ? stepShape(last, may, now) : { kind: null, folder: null, project: null, at: null, running: false }),
            helpers: helpers.map((h) => ({ id: h.id, ...stepShape(h.last, may, now) })), helperCount: all.length,
        },
    };
}
// called: its last call to the hub, which is something it does itself
const workOf = (w, called, now) => ({ ...w.shown, waiting: w.helpers.length > 0 && now - Math.max(w.did, called) > WAIT_MS });

// The folder rows: one for each agent, and one for each helper that works somewhere else. Who is in the same folder shares a row: the agent's, or
// else that of the helper that was there first. `rowOfHelper`: helper id -> its row
function folderRows(own, here) {
    const folders = [];
    const rowOfHelper = new Map();
    const same = (a, b) => a.project.slug === b.project.slug && a.folder === b.folder;
    for (const [key, w] of own) {
        if (!here.has(key)) continue;
        const rows = w.place ? [{ row: `folder:${key}`, key, own: true, helpers: [], ...w.place }] : [];
        for (const h of [...w.helpers].reverse()) {
            if (!h.place) continue;
            let r = rows.find((x) => same(x, h.place));
            if (!r) { r = { row: `folder:${key}:${h.id}`, key, own: false, helpers: [], ...h.place }; rows.push(r); } else if (!r.own && h.place.end >= r.end) Object.assign(r, h.place); // says what was done there last
            r.helpers.unshift(h);
            rowOfHelper.set(h.id, r.row);
        }
        folders.push(...rows);
    }
    return { folders, rowOfHelper };
}
const helperShape = (h, who) => ({ id: h.id, key: h.key, colour: who(h.key).colour, kind: h.last.kind });
const manned = (x) => x.agents.length > 0 || x.helpers.length > 0; // somebody is on it

const rowOf = (e) => (e[PLACE] ? e[PLACE].key : e[THING]);
// The things as rows with their project, and where each agent stands. `here`: the agents that have a tile, the only ones that stand somewhere.
// `known`: null when nobody asks who picked something up. `hour` may be longer: who did nothing for an hour stands nowhere.
function rowsOf(db, hour, who, now, known, here, may, own, memo) {
    const visible = may.personal ? null : domains.names().filter((d) => !PERSONAL.has(d));
    // The nearest project above a record. An old entity that is a project now is that project's record. One step first: it is nearly always enough,
    // and to look further up reads everything that names the project.
    const seen = memo.above || (memo.above = new Map());
    const above = (rec) => { const key = `${rec.domain}:${rec.id}`; if (!seen.has(key)) seen.set(key, find(rec)); return seen.get(key); };
    const find = (rec) => {
        try {
            for (const depth of [1, undefined]) {
                const { record, parents } = graph.partOf(db, { ...rec, depth }, { visible });
                if (record.domain === 'projects') return { project: record.id, name: 'Details' };
                const p = parents.find((x) => x.domain === 'projects');
                if (p || !parents.length) return p ? { project: p.id } : null;
            }
            return null;
        } catch (err) { return null; } // gone, or its domain is switched off
    };
    const last = new Map(); // where each agent stands
    const calledAt = new Map();
    for (const e of hour) if (e.at >= now - WINDOW_MS && here.has(e.key) && onThing(e)) { last.set(e.key, rowOf(e)); calledAt.set(e.key, e.at); }
    const { folders, rowOfHelper } = folderRows(own, here);
    for (const f of folders) if (f.own && f.at >= (calledAt.get(f.key) || 0)) last.set(f.key, f.row);
    const rows = touched(hour, rowOf).map((t) => {
        const place = t.place || {};
        const up = place.rec ? above(place.rec) : null;
        const project = up ? up.project : place.project || null;
        // "PR #7" says enough only in the box of its own repo
        const name = (up && up.name) || (project && project === place.project && place.name) || t.name;
        const agents = [...t.agents].filter(([key]) => last.get(key) === t.key);
        const pass = known && passOf(db, t, who, now, known);
        const item = {
            id: opaque(`row:${t.key}`), name, at: t.at, change: t.change,
            agents: agents.map(([key]) => ({ key, ...who(key) })).sort(byColour), helpers: [],
            together: t.record && agents.length > 1 && agents.every(([, a]) => now - a.last <= TOGETHER_MS),
            pass: pass && (pass.certain || last.get(pass.to.key) === t.key) ? pass : null, // "is on it now" is not said of one that went on
        };
        return { t, project, item };
    });
    return { rows, folders, last, rowOfHelper };
}

// The last calls and steps; a helper's step names the `helper`. The item of a call and of a step is given by the caller, null when that is not shown.
function movesOf(hour, own, here, now, itemOf, stepOf) {
    const moves = hour.filter((e) => e.key !== 'admin' && e.at >= now - MOVES_MS).slice(-MOVES_MAX)
        .map((e) => ({ id: e.id, at: e.at, key: e.key, item: onThing(e) ? itemOf(e) : null, change: e.change, ...(e.search ? { search: true } : {}) }));
    // The steps of its own work, numbered apart from the calls
    for (const [key, w] of own) {
        if (here.has(key)) for (const e of w.steps) if (e.at >= now - MOVES_MS) moves.push({ id: e.n, at: e.at, key, item: e.project ? stepOf(key, e) : null, change: false, kind: e.kind, ...(e.sub ? { helper: helperId(key, e) } : {}) });
    }
    return moves.sort((a, b) => a.at - b.at || a.id - b.id).slice(-MOVES_MAX);
}

// The rows as boxes, and the last calls
function roomsOf(db, hour, who, now, { rows, folders, last, rowOfHelper }, here, may, own, [roomsMax, itemsMax] = [ROOMS_MAX, ROOM_ITEMS_MAX]) {
    const title = db.prepare('SELECT title FROM projects WHERE slug = ?');
    const boxes = new Map();
    for (const { t, project, item } of rows) {
        const key = project ? `project:${project}` : t.key;
        const b = boxes.get(key) || { id: opaque(`box:${key}`), name: project ? clip(title.get(project).title, 60) : null, rows: [] };
        b.rows.push({ item, order: t.order });
        boxes.set(key, b);
    }
    for (const f of folders) {
        const key = `project:${f.project.slug}`;
        const b = boxes.get(key) || { id: opaque(`box:${key}`), name: clip(f.project.title, 60), rows: [] };
        const on = f.own && last.get(f.key) === f.row;
        b.rows.push({ item: { id: opaque(`row:${f.row}`), name: f.folder || 'Top folder', at: f.running ? f.at : f.end, folder: true, kind: f.kind, running: f.running, change: false, agents: on ? [{ key: f.key, ...who(f.key) }] : [], helpers: f.helpers.map((h) => helperShape(h, who)), together: false, pass: null }, order: hour.filter((e) => e.at <= f.at).length - 0.5 });
        boxes.set(key, b);
    }
    // By the last event and not by its time, so that two of the same moment never change places
    const first = (a, b) => manned(b.item) - manned(a.item) || b.order - a.order;
    const most = (list, busy, max) => list.slice(0, Math.max(max, list.filter(busy).length));
    for (const b of boxes.values()) b.rows.sort(first);
    const newest = (b) => Math.max(...b.rows.map((r) => r.order));
    const busy = (b) => manned(b.rows[0].item);
    const rooms = most([...boxes.values()].sort((a, b) => busy(b) - busy(a) || newest(b) - newest(a)), busy, roomsMax).map((b) => {
        const items = most(b.rows, (r) => manned(r.item), itemsMax).map((r) => r.item);
        return { id: b.id, name: b.name, items, more: b.rows.length - items.length };
    });
    const sent = new Set(rooms.flatMap((b) => b.items.map((x) => x.id)));
    const shown = (row) => { const id = opaque(`row:${row}`); return sent.has(id) ? id : null; };
    return { rooms, moves: movesOf(hour, own, here, now, (e) => shown(rowOf(e)), (key, e) => (!may.folders ? null : shown(e.sub ? rowOfHelper.get(helperId(key, e)) : `folder:${key}`))) };
}

// The boxes of one agent alone, all of them: what it touched in the last hour, with every folder that it and its helpers worked in
function ownRooms(db, key, hour, who, now, here, may, own, memo) {
    const mine = hour.filter((e) => e.key === key);
    const alone = new Map([...own].filter(([k]) => k === key));
    const stand = rowsOf(db, mine, who, now, null, here, may, alone, memo);
    const same = (a, b) => a.project.slug === b.project.slug && a.folder === b.folder;
    if (may.folders) {
        for (const e of signals.steps(key, now)) {
            if (e.project && now - over(e, now) <= WINDOW_MS && !stand.folders.some((f) => same(f, e))) stand.folders.push({ ...e, row: `folder:${key}:${e.project.slug}:${e.folder || ''}`, key, own: false, helpers: [], end: over(e, now) });
        }
    }
    return roomsOf(db, mine, who, now, stand, here, may, alone, [Infinity, Infinity]).rooms;
}

// The rows and folders as things: two rows of one record are one, and so is a folder where several work. For the map and the lines.
function thingsAt(db, who, now, { rows, last }, here, may, own) {
    const things = new Map(); // by place, so two rows of one record are one thing
    const put = (key, thing, agents, helpers = []) => {
        const t = things.get(key);
        if (!t) { things.set(key, { ...thing, key, agents: new Set(agents), helpers }); return; }
        const first = Math.min(t.first, thing.first ?? t.first);
        if (thing.at >= t.at) Object.assign(t, thing);
        t.first = first;
        for (const k of agents) t.agents.add(k);
        t.helpers = [...t.helpers, ...helpers];
    };
    const keyOf = new Map(); // the row -> its thing
    for (const { t, project, item } of rows) {
        const about = t.key.startsWith('about:');
        let rec = null;
        let part = t.key.startsWith('projects:') && t.key.includes('#') ? item.name : null;
        let slug = project;
        if (!about && !part) {
            const at = t.thing.indexOf(':');
            if (at < 1 || at === t.thing.length - 1) continue; // no record: something personal, or something in a whole domain
            const [domain, id] = graph.canon(db, t.thing.slice(0, at), t.thing.slice(at + 1));
            if (domain === 'projects' && may.titles) { part = 'Details'; slug = id; } else rec = `${domain}:${id}`;
        }
        if (!rec && !slug) continue;
        const key = rec || (about ? t.key : `projects:${slug}#${part}`);
        keyOf.set(t.key, key);
        put(key, { rec, project: slug, kind: rec ? NOUN[domainOfItem({ domain: rec.split(':')[0] })] || 'record' : about ? 'pr' : part.toLowerCase(), name: may.titles ? (part || item.name) : null, first: t.first, at: item.at, change: item.change }, item.agents.map((a) => a.key));
    }
    const folderKey = (e) => `folder:${e.project.slug}:${e.folder || ''}`;
    if (may.folders) {
        for (const [key, w] of own) {
            const on = last.get(key) === `folder:${key}` ? folderKey(w.place) : null;
            for (const e of w.steps) if (e.project) put(folderKey(e), { rec: null, project: e.project.slug, kind: 'folder', name: e.folder || 'Top folder', first: e.at, at: over(e, now), change: false }, on === folderKey(e) ? [key] : []);
            if (here.has(key)) for (const h of w.helpers) if (h.place) put(folderKey(h.place), { at: h.place.end }, [], [helperShape(h, who)]); // the item is there: its steps made it
        }
    }
    return { things, put, keyOf, folderKey };
}
const onIt = (t) => t.agents.size > 0 || t.helpers.length > 0;
// The records something is linked to. A project's own tasks are left out: they lie around it.
function linksOf(db, t, visible, memo) {
    const linked = memo.linked || (memo.linked = new Map());
    const [domain, id] = t.rec ? [t.rec.slice(0, t.rec.indexOf(':')), t.rec.slice(t.rec.indexOf(':') + 1)] : ['projects', t.project];
    const key = `${domain}:${id}`;
    if (!linked.has(key)) {
        let list = [];
        try { list = graphAccess.neighbors(db, { domain, id }, { visible: [...visible] }).neighbors; } catch (err) { list = []; } // no links of its own, or gone
        linked.set(key, list.filter((n) => domain !== 'projects' || n.domain !== 'agent_tasks'));
    }
    return linked.get(key);
}
const idOf = (key) => opaque(`spot:${key}`);

// The things at their places on the map
function mapOf(db, screen, hour, who, now, stand, here, may, own, memo) {
    const { things, keyOf, folderKey } = thingsAt(db, who, now, stand, here, may, own);
    const map = places.view(db, screen, now, [...things.values()].filter((t) => t.rec).map((t) => t.rec));
    for (const t of things.values()) t.spot = t.rec ? places.placeOf(db, screen, map, t.rec) : places.projectAt(db, map, t.project);
    const placed = [...things.values()].filter((t) => t.spot).sort((a, b) => onIt(b) - onIt(a) || b.at - a.at);
    const kept = placed.slice(0, Math.max(MAP_ITEMS_MAX, placed.filter(onIt).length));
    const ring = places.ringPlaces(db, screen, map, kept.filter((t) => !t.rec), now);
    const items = kept.map((t) => ({ t, spot: t.rec ? t.spot : ring.get(t.key) })).filter((x) => x.spot);
    const sent = new Set(items.map((x) => x.t.key));
    const shown = (key) => (sent.has(key) ? idOf(key) : null);

    const links = [];
    if (may.titles) {
        for (const { t, spot } of items) {
            if (!t.agents.size || t.kind === 'folder' || t.kind === 'pr') continue;
            for (const n of linksOf(db, t, map.may, memo).flatMap((x) => {
                const p = x.domain === 'projects' ? places.projectAt(db, map, x.id) : places.placeOf(db, screen, map, `${x.domain}:${x.id}`);
                return p && !(x.domain === 'projects' && p.area === spot.area) ? [p] : []; // not to the circle it lies in
            }).slice(0, MAP_LINKS_MAX)) links.push([spot.x, spot.y, n.x, n.y]);
        }
    }
    return {
        rev: map.body.rev,
        items: items.map(({ t, spot }) => ({ id: idOf(t.key), x: spot.x, y: spot.y, kind: t.kind, name: t.name, area: spot.area, at: t.at, change: t.change, agents: [...t.agents].sort(), helpers: t.helpers })),
        links,
        moves: movesOf(hour, own, here, now, (e) => shown(keyOf.get(rowOf(e))), (key, e) => (may.folders ? shown(folderKey(e)) : null)),
    };
}

// When the longer window of the lines began: the start of the last of TRANSIT_HALVES half hours, counted back, in which an agent did anything
function workingSince(db, now, trail) {
    const before = db.prepare("SELECT at FROM audit_log WHERE at < ? AND actor != 'admin' AND actor NOT IN (SELECT key_name FROM live_agents WHERE shown = 0) ORDER BY at DESC LIMIT 1");
    const halves = [...new Set(trail.flatMap((f) => [...f.halves]))].sort((a, b) => b - a);
    let from = now + 1;
    for (let i = 0; i < TRANSIT_HALVES; i += 1) {
        const row = before.get(new Date(from).toISOString());
        const half = Math.max(row ? Math.floor(Date.parse(row.at) / HALF_MS) : 0, halves.find((h) => h * HALF_MS < from) || 0);
        if (!half) break;
        from = half * HALF_MS;
    }
    return Math.min(from, now);
}
// The place of each station in its line, for each kind of screen: the first touched came first, and that stays so while it is there
const ORDER = new Map();
// A note or a paper has no project of its own. When it is linked to exactly one, it is a station on that line; with several no line is the right one.
function onlyProject(db, t, visible, memo) {
    if (!/^(notes|papers):/.test(t.rec) || !visible.has('projects')) return null;
    const ids = new Set(linksOf(db, t, visible, memo).filter((n) => n.domain === 'projects').map((n) => n.id));
    return ids.size === 1 ? [...ids][0] : null;
}
// The things as stations, a line for each project
function transitOf(db, screen, hour, who, now, stand, here, may, own, memo, { today, readFrom, off }) {
    const trail = may.folders ? signals.trail().filter((f) => !off.has(f.agent)) : [];
    const since = workingSince(db, now, trail);
    if (!memo.long) {
        const older = since < readFrom ? eventsOf(db, read(db, since, readFrom), may).filter((e) => !off.has(e.key)) : [];
        memo.long = [...older, ...today];
    }
    const events = memo.long.filter((e) => e.at >= since && onThing(e) && (e[REC] || e[ABOUT]));
    const chosen = new Set(stand.last.values());
    for (let i = events.length - 1; i >= 0 && chosen.size < TRANSIT_ROWS; i -= 1) chosen.add(rowOf(events[i]));
    const { things, put, keyOf, folderKey } = thingsAt(db, who, now, rowsOf(db, events.filter((e) => chosen.has(rowOf(e))), who, now, null, here, may, own, memo), here, may, own);
    for (const f of trail) if (f.last >= since) put(folderKey(f), { rec: null, project: f.project.slug, kind: 'folder', name: f.folder || 'Top folder', first: f.first, at: f.last, change: false }, []);

    const visible = places.sees(db, screen);
    const title = db.prepare('SELECT title FROM projects WHERE slug = ?');
    const lines = new Map();
    for (const t of things.values()) {
        if (t.rec && !visible.has(domainOfItem({ domain: t.rec.slice(0, t.rec.indexOf(':')) }))) continue;
        if (t.rec && !t.project) t.project = onlyProject(db, t, visible, memo);
        const project = visible.has('projects') && t.project ? title.get(t.project) : null;
        if (!project && !t.rec && t.project) continue; // a folder or the log of a project that is gone
        const key = project ? t.project : '';
        const line = lines.get(key) || { key, name: project ? clip(project.title, 60) : 'Papers and notes', stations: [] };
        line.stations.push(t);
        lines.set(key, line);
    }
    const first = (a, b) => onIt(b) - onIt(a) || b.at - a.at;
    const most = (list, busy, max) => list.slice(0, Math.max(max, list.filter(busy).length));
    for (const l of lines.values()) l.stations.sort(first);
    const few = most([...lines.values()].sort((a, b) => first(a.stations[0], b.stations[0])), (l) => onIt(l.stations[0]), LINES_MAX);
    const kept = new Map(most(few.flatMap((l) => l.stations).sort(first), onIt, STATIONS_MAX).map((t) => [t.key, t]));

    const kind = `${+screen.titles}${+screen.notes}${+screen.personal}`;
    const had = ORDER.get(kind) || new Map();
    const order = new Map([...kept.values()].sort((a, b) => (had.get(a.key) ?? Infinity) - (had.get(b.key) ?? Infinity) || a.first - b.first).map((t, i) => [t.key, i]));
    ORDER.set(kind, order);
    const shown = (key) => (kept.has(key) ? idOf(key) : null);
    const links = [];
    for (const t of kept.values()) {
        if (!t.agents.size || t.kind === 'folder' || t.kind === 'pr') continue;
        for (const n of linksOf(db, t, visible, memo)) {
            const other = kept.get(`${n.domain}:${n.id}`);
            if (other && other.project !== t.project && links.length < MAP_LINKS_MAX) links.push([idOf(t.key), idOf(other.key)]);
        }
    }
    return {
        lines: few.map((l) => ({ ...l, stations: l.stations.filter((t) => kept.has(t.key)).sort((a, b) => order.get(a.key) - order.get(b.key)) })).filter((l) => l.stations.length)
            .sort((a, b) => order.get(a.stations[0].key) - order.get(b.stations[0].key))
            .map((l) => ({ id: opaque(`line:${l.key}`), name: l.name, stations: l.stations.map((t) => ({ id: idOf(t.key), name: t.name, kind: t.kind, at: t.at, change: t.change, agents: [...t.agents].sort(), helpers: t.helpers })) })),
        links,
        moves: movesOf(hour, own, here, now, (e) => shown(keyOf.get(rowOf(e))), (key, e) => (may.folders ? shown(folderKey(e)) : null)),
    };
}
// The rest of the screen does not wait for the map or the lines
function safely(make, ...args) {
    try { return make(...args); } catch (err) { console.error('live map failed:', err.message); return null; }
}

// The day in blocks: the projects (or parts of the hub) with the most changes, by whom, and how many tasks were finished there.
function blocksOf(db, inDay, who, may, since) {
    const blocks = new Map();
    const project = db.prepare('SELECT p.title FROM agent_tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?');
    for (const e of inDay) {
        if (!e.change || e.key === 'admin' || e.tool || NO_THING.has(e.area)) continue;
        if (e[ABOUT] && !e[ABOUT].id) continue; // work somewhere the hub has no project for
        const ofTask = e[ABOUT] || (e.area === 'agent_tasks' && /^\w+:\d+$/.test(e[THING] || '') ? project.get(Number(e[THING].split(':')[1])) : null);
        let name;
        if (e.area === 'personal') name = 'Something personal';
        else if (!may.titles) name = upper(ofTask ? PLURAL.projects : PLURAL[e.area] || e.what);
        else name = ofTask ? clip(ofTask.title, 60) : (['projects', 'papers'].includes(e.area) && e.title && clip(e.title, 60)) || upper(e.area === 'connector' ? e.what : PLURAL[e.area] || e.what);
        const b = blocks.get(name) || { name, changes: 0, done: 0, by: new Map() };
        b.changes += 1;
        b.by.set(e.key, (b.by.get(e.key) || 0) + 1);
        blocks.set(name, b);
    }
    if (may.titles) {
        for (const r of db.prepare(`SELECT p.title, COUNT(DISTINCT l.task_id) AS n FROM agent_task_log l JOIN agent_tasks t ON t.id = l.task_id JOIN projects p ON p.id = t.project_id
            WHERE l.status = 'done' AND l.at >= ? AND l.actor NOT IN (SELECT key_name FROM live_agents WHERE shown = 0) GROUP BY p.id`).all(since)) {
            const b = blocks.get(clip(r.title, 60));
            if (b) b.done = r.n;
        }
    }
    return [...blocks.values()].sort((a, b) => b.changes - a.changes || (a.name < b.name ? -1 : 1)).slice(0, BLOCKS_MAX)
        .map((b) => ({ ...b, by: [...b.by].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([key, n]) => ({ ...who(key), n })) }));
}

const read = (db, since, until = null) => db.prepare('SELECT id, at, actor, action, detail FROM audit_log WHERE at >= ? AND at < ? ORDER BY id DESC LIMIT ?').all(new Date(since).toISOString(), until ? new Date(until).toISOString() : '9999', ROWS_MAX).reverse()
    .map((r) => { let detail = null; try { detail = r.detail ? JSON.parse(r.detail) : null; } catch (err) { detail = null; } return { ...r, detail }; });

function dayStart(db, now) {
    const tz = hubTz(db, now);
    return { tz, start: startOfDay(todayIn(tz, new Date(now)), tz) };
}

// memo: keeps the events between two answers when only the agents' own work changed; reading them is most of the time this takes
function build(db, screen, now = Date.now(), memo = {}) {
    const may = { titles: screen.titles, personal: screen.personal, notes: screen.notes && screen.titles, folders: screen.titles && domains.isEnabled(db, 'projects') };
    const { tz, start } = dayStart(db, now);
    const off = new Set(screen.hidden ? [] : screens.agents(db).filter((a) => !a.shown).map((a) => a.key)); // hidden: only for the admin (services/agentsBoard.js)
    // The hour before the last one as well: just after midnight there is no "earlier today" to tell who had been on a thing before
    const readFrom = Math.min(start, now - 2 * WINDOW_MS);
    const today = memo.events || (memo.events = eventsOf(db, read(db, readFrom), may).filter((e) => !off.has(e.key)));
    const own_ = new Map(signals.agents(now).filter((key) => !off.has(key)).map((key) => [key, ownWork(key, may, now)]).filter(([, w]) => w));
    const hour = today.filter((e) => e.at >= now - WINDOW_MS);
    const keys = [...new Set(today.filter((e) => e.key !== 'admin').map((e) => e.key))];
    const known = screens.agentsFor(db, [...new Set([...keys, ...own_.keys(), ...signals.agents(now).filter((key) => !off.has(key))])]);
    // `ask`: only whether it may be named here, for an agent that did nothing today
    const who = (key, ask) => (key === 'admin' ? { name: 'You', colour: -1 } : ask ? !off.has(key) && known.has(key) : { name: known.get(key).name, colour: known.get(key).colour });

    const inPlace = (a, b) => (a.key === 'admin') - (b.key === 'admin') || a.colour - b.colour || (a.key < b.key ? -1 : 1); // fixed: nothing jumps when somebody does something
    const lanes = [...new Set(hour.map((e) => e.key))].map((key) => {
        const own = hour.filter((e) => e.key === key);
        const seen = new Map(); // the things of this lane, numbered as they came
        return { key, ...who(key), last: own[own.length - 1].at, bars: barsOf(db, own, key, may, now), dots: own.map((e) => { if (e.tool) return { id: e.id, at: e.at, change: e.change, tool: true }; if (!seen.has(e[THING])) seen.set(e[THING], seen.size); return { id: e.id, at: e.at, change: e.change, thing: seen.get(e[THING]) }; }) };
    }).sort(inPlace);

    const before = new Set(today.filter((e) => e.at < now - WINDOW_MS).map((e) => `${e.key} ${e[THING]}`));
    const things = thingsOf(db, hour, who, now, before);

    // Since when it is at what it does now, without the pauses before. A task can be claimed for days
    const sinceOf = (key, claimed) => work.goingSince(db, key, now, { others: [claimed, ...today.filter((e) => e.key === key).map((e) => e.at)], floor: claimed }) ?? claimed;
    const working = lanes.filter((l) => l.key !== 'admin').flatMap((l) => {
        const row = db.prepare(`${TASKS} WHERE t.claimed_by = ? AND t.status = 'claimed' AND t.updated_at >= ? ORDER BY t.updated_at DESC LIMIT 1`).get(l.key, new Date(now - TASK_MS).toISOString());
        const doing_ = own_.get(l.key);
        if (!doing_ && now - l.last > WORKING_MS && !(row && now - Math.max(l.last, Date.parse(row.updated_at)) <= QUIET_MS)) return [];
        const bar = l.bars[l.bars.length - 1];
        const from = bar.from;
        const own = hour.filter((e) => e.key === l.key && e.at >= from);
        // Without a task: what it finished just now, or else what it has been touching since
        const done = !row && db.prepare(`SELECT l.at, l.task_id, t.title, t.project_id, p.title AS project FROM agent_task_log l JOIN agent_tasks t ON t.id = l.task_id LEFT JOIN projects p ON p.id = t.project_id WHERE l.actor = ? AND l.status = 'done' AND l.at >= ? ORDER BY l.id DESC LIMIT 1`).get(l.key, new Date(from - 3000).toISOString());
        const since = done && own.filter((e) => e.at > Date.parse(done.at) + MOVED_ON_MS);
        const helped = Boolean(doing_) && doing_.helpers.length > 0;
        // Its helpers may go on after it finished: then it says so for a while and is at work again
        const finished = Boolean(done) && !since.length && !(doing_ && doing_.from > Date.parse(done.at) + MOVED_ON_MS) && !(helped && now - l.last > DONE_MS);
        if (finished && now - l.last > DONE_MS) { bar.on = false; return []; }
        bar.on = true;
        const head = row ? null : finished ? { title: may.titles ? `Finished: ${clip(done.title, 100)}` : 'Finished its task', sub: (may.titles && done.project) || '' } : headline(since && since.length ? since : own);
        const note = row && may.notes && db.prepare('SELECT at, text FROM agent_task_log WHERE task_id = ? AND actor = ? AND text IS NOT NULL ORDER BY id DESC LIMIT 1').get(row.id, l.key);
        // What a finished task came to, from when it was first claimed
        const began = finished ? db.prepare("SELECT MIN(at) AS at FROM agent_task_log WHERE task_id = ? AND actor = ? AND status = 'claimed'").get(done.task_id, l.key).at : null;
        // With a task that has a project the path tells that project from everything else (`home`)
        const job = row ? { project: row.project_id, from: Date.parse(row.claimed_at) } : finished ? { project: done.project_id, from: began ? Date.parse(began) : from } : null;
        if (job && job.project) {
            const mine = hour.filter((e) => e.key === l.key); // also what came before a pause
            markAside(db, mine, job);
            const aside = new Set(mine.filter((e) => e.aside).map((e) => e.id));
            l.home = true;
            l.dots = l.dots.map((d) => (aside.has(d.id) ? { ...d, aside: true } : d));
        }
        // All of it, pauses too; one that began before what was read here has no counts
        const during = !began ? own : Date.parse(began) >= readFrom ? today.filter((e) => e.key === l.key && e.at >= Date.parse(began)) : null;
        const from_ = things.find((t) => t.pass && t.pass.to.key === l.key);
        // The newest thing it wrote, on its task or in the log of a project or paper
        const wrote = [...own].reverse().find((e) => e.text);
        const newest = wrote && !(note && Date.parse(note.at) >= wrote.at - 3000) ? { at: wrote.at, text: wrote.text } : note ? { at: Date.parse(note.at), text: clip(note.text, NOTE_MAX) } : null;
        return [{
            key: l.key, name: l.name, colour: l.colour, work: doing_ && !finished ? workOf(doing_, l.last, now) : null, since: row ? sinceOf(l.key, Date.parse(row.claimed_at)) : from,
            task: row ? taskShape(row, may) : null, head, tool: finished ? null : toolNow(own, now), note: newest,
            last: Math.max(l.last, row ? Date.parse(row.updated_at) : 0, doing_ ? doing_.alive : 0), picked: from_ ? from_.pass.from.name : null,
            done: finished ? { title: may.titles ? clip(done.title, 110) : null, at: Date.parse(done.at), took: began ? Math.max(0, Date.parse(done.at) - Date.parse(began)) : null, reads: during && during.filter((e) => !e.change).length, changes: during && during.filter((e) => e.change).length } : null,
            reads: own.filter((e) => !e.change).length, changes: own.filter((e) => e.change).length, areas: new Set(own.map((e) => e.area)).size,
            recent: own.slice(-8).reverse(),
        }];
    });
    // Seen only by their own work: nothing from them in the hub for an hour
    for (const [key, w] of own_) {
        if (lanes.some((l) => l.key === key)) continue;
        const row = db.prepare(`${TASKS} WHERE t.claimed_by = ? AND t.status = 'claimed' AND t.updated_at >= ? ORDER BY t.updated_at DESC LIMIT 1`).get(key, new Date(now - TASK_MS).toISOString());
        working.push({ key, ...who(key), work: workOf(w, 0, now), since: row ? sinceOf(key, Date.parse(row.claimed_at)) : Math.min(...w.steps.map((e) => e.at)), task: row ? taskShape(row, may) : null, head: null, tool: null, note: null, last: w.alive, picked: null, done: null, reads: 0, changes: 0, areas: 0, recent: [] });
    }
    working.sort((a, b) => a.since - b.since);
    for (const w of working) w.steps = w.done ? null : signals.progress(w.key, now); // { done, total } of its own list of steps
    // Who did nothing in the hub for an hour, but worked, has a row as well
    for (const key of signals.agents(now)) {
        if (off.has(key)) continue;
        const bands = workBands(key, now);
        if (!bands.work.length) continue;
        let lane = lanes.find((l) => l.key === key);
        if (!lane) {
            const w = working.find((x) => x.key === key), bars = []; // a long pause ends a bar, as it does for calls
            for (const [from, to] of bands.work) { const bar = bars[bars.length - 1]; if (bar && from - bar.to <= WORKING_MS) bar.to = to; else bars.push({ from, to, on: false, title: null }); }
            const bar = bars[bars.length - 1];
            Object.assign(bar, { on: Boolean(w), title: w && w.task ? w.task.title : null });
            lane = { key, ...who(key), last: bar.to, bars, dots: [] };
            lanes.push(lane);
        }
        Object.assign(lane, bands);
    }
    lanes.sort(inPlace);

    const needs = db.prepare(`${TASKS} WHERE t.status IN ('proposed', 'blocked') ORDER BY t.updated_at DESC LIMIT 20`).all().map((r) => {
        const at = Date.parse(r.updated_at);
        const by = r.status === 'blocked' ? r.claimed_by : r.created_by;
        const reason = r.status === 'blocked' && may.notes ? db.prepare(`SELECT text FROM agent_task_log WHERE task_id = ? AND status = 'blocked' AND text IS NOT NULL ORDER BY id DESC LIMIT 1`).get(r.id) : null;
        return { ...taskShape(r, may), kind: r.status, by: !by ? null : by === 'admin' ? 'You' : known.get(by)?.name || screens.agentsFor(db, [by]).get(by).name, at, fresh: now - at <= FRESH_MS, note: reason ? clip(reason.text, NOTE_MAX) : null };
    });

    // Finished tasks whose pull request is still open
    const prs = db.prepare("SELECT COUNT(DISTINCT x.repo || '#' || x.number) AS n FROM task_prs x JOIN agent_tasks t ON t.id = x.task_id WHERE x.state = 'open' AND t.status = 'done'").get().n;

    const inDay = today.filter((e) => e.at >= start);
    const done = db.prepare(`SELECT COUNT(DISTINCT task_id) AS n FROM agent_task_log WHERE status = 'done' AND at >= ? AND actor NOT IN (SELECT key_name FROM live_agents WHERE shown = 0)`).get(new Date(start).toISOString()).n;
    const here = new Set(working.map((w) => w.key));
    const stand = rowsOf(db, hour, who, now, before, here, may, own_, memo);
    return {
        now, tz, rev: today.length ? today[today.length - 1].id : 0, window: WINDOW_MS, screen: { name: screen.name },
        ...(memo.only ? { ownRooms: ownRooms(db, memo.only, hour, who, now, here, may, own_, memo) } : {}),
        working, needs, prs, lanes, things, ...roomsOf(db, hour, who, now, stand, here, may, own_),
        ...(screen.view === 'map' ? { map: safely(mapOf, db, screen, hour, who, now, stand, here, may, own_, memo) } : {}),
        ...(screen.view === 'transit' && may.titles ? { transit: safely(transitOf, db, screen, hour, who, now, stand, here, may, own_, memo, { today, readFrom, off }) } : {}),
        feed: hour.slice(-6).reverse().map((e) => ({ ...e, ...who(e.key) })),
        day: { start, done, blocks: blocksOf(db, inDay, who, may, new Date(start).toISOString()), changes: inDay.filter((e) => e.change).length, agents: new Set(inDay.filter((e) => e.key !== 'admin').map((e) => e.key)).size, last: today.length ? today[today.length - 1].at : null,
            lanes: keys.map((key) => ({ key, ...who(key), bars: barsOf(db, inDay.filter((e) => e.key === key), key, { titles: false }, now).map(({ from, to }) => ({ from, to })) })).filter((l) => l.bars.length) },
    };
}

// Screens are looked after every second, so an answer is kept while nothing was recorded, for at most CACHE_MS (the minutes on it move on).
// peek gives the kept answer itself: a different object means there is something new to send.
const CACHE_MS = 20 * 1000;
const cache = new Map();
function peek(db, screen, now = Date.now()) {
    const mark = db.prepare('SELECT (SELECT MAX(id) FROM audit_log) AS a, (SELECT MAX(id) FROM agent_task_log) AS l, (SELECT MAX(updated_at) FROM agent_tasks) AS t, (SELECT json_group_array(json_array(key_name, label, shown)) FROM live_agents) AS n, (SELECT json_group_array(json_array(name, title, personal)) FROM connectors) AS c').get();
    const map = screen.view === 'map'; // its own kind, as the lines: the other screens do not pay for it
    const kind = `${+screen.titles}${+screen.notes}${+screen.personal}${map ? 'm' : screen.view === 'transit' ? 't' : ''}${screen.hidden ? 'h' : ''}`;
    const stamp = JSON.stringify(mark);
    const rev = () => `${signals.rev()} ${map ? places.version(db) : ''}`; // asked again after building, which may give out new places
    let kept = cache.get(kind);
    const fresh = kept && kept.stamp === stamp && now - kept.read <= CACHE_MS && now >= kept.at;
    if (fresh && kept.rev === rev()) return kept;
    const memo = fresh ? kept.memo : {};
    const data = build(db, screen, now, memo);
    kept = { stamp, rev: rev(), at: now, read: fresh ? kept.read : now, memo, data };
    cache.set(kind, kept);
    return kept;
}
const present = (kept, screen, now = Date.now(), shows = []) => ({ ...kept.data, now, shows, screen: { name: screen.name, sees: `${+screen.titles}${+screen.notes}${+screen.personal}`, approve: screen.approve, pin: screen.pin, locked: screen.locked, view: screen.view, views: screen.views } });
const current = (db, screen, now = Date.now(), visible = false) => present(peek(db, screen, now), screen, now, require('./liveShows').forScreen(db, screen, visible, now));

// One agent, opened by a tap on its tile: the task it is on, what it wrote and everything it did in the last hour. The same switches as
// the screen's other data: without titles no words at all, the task's description only with "what agents write", personal things nameless.
const BRIEF_MAX = 1500;
const WROTE_MAX = 700;
function detail(db, screen, key, now = Date.now()) {
    const data = build(db, screen, now, { only: key });
    const working = data.working.find((w) => w.key === key);
    const lane = key !== 'admin' && (data.lanes.find((l) => l.key === key) || working); // seen only by its own work: no lane
    if (!lane) return null;
    const may = { titles: screen.titles, personal: screen.personal, notes: screen.notes && screen.titles };
    const own = eventsOf(db, read(db, now - WINDOW_MS), may).filter((e) => e.key === key);
    const aside = new Set((lane.dots || []).filter((d) => d.aside).map((d) => d.id));
    for (const e of own) if (aside.has(e.id)) e.aside = true;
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
        events: own.slice(-40).reverse(), rooms: data.ownRooms,
    };
}

module.exports = { isWrite, eventsOf, NOUN, detail, build, current, peek, present, WINDOW_MS, WORKING_MS, FRESH_MS, PERSONAL };
