// The first briefing hooks (see services/briefing.js). Each returns { attention, upcoming } and may throw: the
// collector skips a hook that does. Text carries no booking reference, address or name: flights say airline
// code + number, airport codes and dates; places and digests say only counts and dates.
const { today, dayDiff } = require('./briefing');
const { hubTz } = require('./lib/tz');

const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;

function inDays(n) {
    if (n <= 0) return 'today';
    if (n === 1) return 'tomorrow';
    return `in ${n} days`;
}

function flights(db, { now, days }) {
    const svc = require('./flights');
    const attention = [];
    const upcoming = [];
    const found = svc.candidateCounts(db).pending;
    if (found > 0) {
        attention.push({
            id: 'flights:candidates:pending',
            severity: 'attention',
            count: found,
            text: `${plural(found, 'found flight')} ${found === 1 ? 'waits' : 'wait'} for review`,
        });
    }
    const todayLocal = today(now, hubTz(db, now));
    const nowMs = now.getTime();
    // Airport-local dates drive the wording; the horizon counts calendar days from today in the briefing's zone.
    for (const f of svc.upcoming(db, { now, limit: 50 })) {
        const label = `${f.airline_iata} ${f.flight_number} ${f.origin_iata} to ${f.dest_iata}`;
        const ref = { domain: 'flights', id: f.id };
        if (f.source_says_cancelled) {
            attention.push({
                id: `flights:${f.id}:source-cancelled-${f.dep_local_date}`,
                severity: 'urgent',
                text: `${label} on ${f.dep_local_date}: a source says it is cancelled`,
                date: f.dep_local_date,
                ref,
            });
            continue;
        }
        if (Date.parse(f.sched_dep) < nowMs) continue; // already departed (in the air)
        const away = dayDiff(todayLocal, f.dep_local_date);
        if (away > days) continue;
        upcoming.push({
            id: `flights:${f.id}:departs-${f.dep_local_date}`,
            severity: 'info',
            text: `${label} departs ${inDays(away)} (${f.dep_local_date})`,
            date: f.dep_local_date,
            ref,
        });
    }
    return { attention, upcoming };
}

function places(db) {
    const waiting = require('./places').suggestionCounts(db).pending;
    if (!waiting) return { attention: [], upcoming: [] };
    return {
        attention: [{
            id: 'places:suggestions:pending',
            severity: 'attention',
            count: waiting,
            text: `${plural(waiting, 'spot')} ${waiting === 1 ? 'needs' : 'need'} a name`,
        }],
        upcoming: [],
    };
}

function digests(db, { now }) {
    const w = require('./adminStats').digestWatch(db, now);
    if (!w.missing) return { attention: [], upcoming: [] };
    return {
        attention: [{
            id: `digests:missing:${w.expectedDaily}`,
            severity: 'attention',
            text: `The daily digest for ${w.expectedDaily} has not arrived`,
            date: w.expectedDaily,
        }],
        upcoming: [],
    };
}

// Active deadlines. Each item has its own windows (lead_days, urgent_days): overdue or inside the urgent window is
// urgent, inside the lead window is attention (both go to `attention`), and an item due inside the briefing
// horizon but outside its lead window is info under `upcoming`. Text has the title (written by Atit) and dates
// only: never the reference, amount or notes.
function deadlines(db, { now, days }) {
    const svc = require('./deadlines');
    const attention = [];
    const upcoming = [];
    // 730 is the largest lead_days, so this reaches every item that could be in a window.
    for (const d of svc.upcoming(db, { days: 730, limit: svc.LIST_MAX, now })) {
        const ref = { domain: 'deadlines', id: d.id };
        const base = `deadlines:${d.id}:due-${d.due_date}`;
        if (d.overdue) {
            attention.push({ id: `${base}:overdue`, severity: 'urgent', text: `Overdue: ${d.title} (was due ${d.due_date})`, date: d.due_date, ref });
            continue;
        }
        const left = d.days_left;
        const text = `${d.title} due ${left === 0 ? 'today' : `in ${plural(left, 'day')}`} (${d.due_date})`;
        if (d.window === 'urgent') attention.push({ id: base, severity: 'urgent', text, date: d.due_date, ref });
        else if (d.window === 'attention') attention.push({ id: base, severity: 'attention', text, date: d.due_date, ref });
        else if (left <= days) upcoming.push({ id: base, severity: 'info', text, date: d.due_date, ref });
    }
    return { attention, upcoming };
}

// Trips (plan decision 7). Ongoing trips and trips starting inside the horizon are info under `upcoming`; a trip that
// starts within 14 days with a linked active deadline that is overdue or due on or before its start is attention
// (urgent when the deadline is overdue or due within 3 days). Ids carry the start date (and the deadline id), so a
// changed title keeps the id and moved dates make a new one. Text: the trip's destination (else title), the
// deadline title and dates only: never references, notes, places, booking codes or money. Cancelled and past
// trips and undated trips give nothing.
const TRIP_DEADLINE_DAYS = 14;
const TRIP_URGENT_DAYS = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;

function trips(db, { now, days }) {
    const svc = require('./trips');
    const attention = [];
    const upcoming = [];
    const todayLocal = today(now, hubTz(db, now));
    const rows = db.prepare(`SELECT * FROM trips WHERE COALESCE(start_date, end_date) IS NOT NULL
        AND (status_override IS NULL OR status_override != 'cancelled') ORDER BY COALESCE(start_date, end_date), id`).all();
    const pending = db.prepare(`SELECT id, title, due_date FROM deadlines WHERE trip_id = ? AND status = 'active' ORDER BY due_date, id`);
    const flown = db.prepare("SELECT 1 FROM flights WHERE trip_id = ? AND status != 'cancelled' LIMIT 1");
    for (const r of rows) {
        const t = svc.timing(r, todayLocal);
        const start = r.start_date || r.end_date;
        const end = r.end_date || r.start_date;
        const name = r.destination || r.title;
        const ref = { domain: 'trips', id: r.id };
        // Without flights or a zone the hub cannot tell which clock he is on there
        const soon = t.phase === 'ongoing' || (t.phase === 'upcoming' && t.days_to_start <= TRIP_DEADLINE_DAYS);
        if (soon && !r.timezone && !flown.get(r.id)) {
            attention.push({ id: `trips:${r.id}:no-zone`, severity: 'attention', text: `${name} trip has no flights: set its time zone`, date: start, ref });
        }
        if (t.phase === 'ongoing') {
            const total = dayDiff(start, end) + 1;
            const day = dayDiff(start, todayLocal) + 1;
            const text = total === 1 ? `${name}: today, a one-day trip` : `${name}: day ${day} of ${total}, back ${shortDate(end)}`;
            upcoming.push({ id: `trips:${r.id}:ongoing-${start}`, severity: 'info', text, date: start, ref });
            continue;
        }
        if (t.phase !== 'upcoming') continue;
        const away = t.days_to_start;
        if (away <= days) {
            upcoming.push({ id: `trips:${r.id}:starts-${start}`, severity: 'info', text: `${name} starts ${inDays(away)} (${shortDate(start)})`, date: start, ref });
        }
        if (away > TRIP_DEADLINE_DAYS) continue;
        for (const d of pending.all(r.id)) {
            if (d.due_date > start) continue;
            const left = dayDiff(todayLocal, d.due_date);
            attention.push({
                id: `trips:${r.id}:deadline-${d.id}`,
                severity: left < 0 || left <= TRIP_URGENT_DAYS ? 'urgent' : 'attention',
                text: `${d.title} is due before the ${name} trip (starts ${inDays(away)})`,
                date: d.due_date,
                ref,
            });
        }
    }
    return { attention, upcoming };
}

// Names waiting in the entities review queue: a count only, never a name.
function entities(db) {
    const waiting = require('./entitySuggestions').counts(db).pending;
    const attention = [];
    if (waiting) attention.push({ id: 'entities:suggestions:pending', severity: 'attention', count: waiting, text: `${plural(waiting, 'name')} ${waiting === 1 ? 'waits' : 'wait'} for review in Entities` });
    return { attention, upcoming: [] };
}

// A device that hosts something and the Tailscale sync has seen offline longer than the alert hours: one attention item per outage
// (machines:<id>:offline-<since>; the same ids as before migration 040, when this hook was part of entities); nothing while Tailscale
// is unavailable, so the webhooks (which read the briefing) pick it up like any other item.
function machines(db, { now } = {}) {
    let attention = [];
    try { attention = require('./tailscaleSync').offlineItems(db, now || new Date()); } catch (err) { attention = []; }
    return { attention, upcoming: [] };
}

// Active projects untouched for 21+ days by their Gitea repos (last_touched_at; a project with no known date gives nothing).
// One info item per project with a fixed id (projects:<slug>:stale); text: the title and the days only. Also one item per
// project whose location or deployment hosts are not device or network entities (projects:<slug>:hosts): title and a count.
function projects(db, { now }) {
    const svc = require('./projectsGitea');
    const stale = svc.stale(db, now).map((p) => ({
        id: `projects:${p.slug}:stale`,
        severity: 'info',
        text: `${p.title} has not been touched for ${plural(p.days, 'day')}`,
        ref: { domain: 'projects', id: p.slug },
    }));
    // Machine names that are not in the registry (old free text): one item per project, the title and a count only.
    const bySlug = new Map();
    for (const u of require('./projects').hostCheck(db).unlinked) {
        const e = bySlug.get(u.slug) || { slug: u.slug, title: u.title, n: 0 };
        e.n += 1;
        bySlug.set(u.slug, e);
    }
    const hosts = [...bySlug.values()].map((e) => ({
        id: `projects:${e.slug}:hosts`,
        severity: 'info',
        text: `${e.title} has ${plural(e.n, 'machine name')} that ${e.n === 1 ? 'is' : 'are'} not in the device registry`,
        ref: { domain: 'projects', id: e.slug },
    }));
    return { attention: [], upcoming: [...stale, ...hosts] };
}

// Papers still being written (idea, drafting, revision) with a deadline within 30 days (or passed in the last 7): one item per paper with a
// stable id (papers:<slug>:deadline-<date>, so a moved deadline is a new item). Urgent within 3 days or passed, attention within 14, info
// (upcoming) up to 30. Text: the title and the date only, never a brief, log or co-author.
const PAPER_HORIZON = 30;
function papers(db, { now }) {
    const attention = [];
    const upcoming = [];
    const todayLocal = today(now, hubTz(db, now));
    const rows = db.prepare("SELECT slug, title, deadline FROM papers WHERE status IN ('idea', 'drafting', 'revision') AND deadline IS NOT NULL ORDER BY deadline, slug").all();
    for (const r of rows) {
        const left = dayDiff(todayLocal, r.deadline);
        if (left > PAPER_HORIZON || left < -7) continue;
        const text = left < 0 ? `${r.title}: deadline passed ${plural(-left, 'day')} ago (${r.deadline})` : `${r.title}: deadline ${left === 0 ? 'today' : `in ${plural(left, 'day')}`} (${r.deadline})`;
        const item = { id: `papers:${r.slug}:deadline-${r.deadline}`, severity: left <= 3 ? 'urgent' : left <= 14 ? 'attention' : 'info', text, date: r.deadline, ref: { domain: 'papers', id: r.slug } };
        (left <= 14 ? attention : upcoming).push(item);
    }
    overleafItems(db, attention);
    publicationItems(db, now, attention, upcoming);
    return { attention, upcoming };
}

// Publications (services/publications.js): a paper that gained citations in the last days (against the count at the start of that window; the
// first count ever is no gain) and one line for works on ORCID waiting for a decision.
const CITATION_DAYS = 3;
function publicationItems(db, now, attention, upcoming) {
    const from = new Date(now.getTime() - CITATION_DAYS * 86400000).toISOString();
    for (const p of db.prepare('SELECT id, slug, title, citation_count FROM papers WHERE citation_count IS NOT NULL ORDER BY slug').all()) {
        const rows = db.prepare('SELECT count, at FROM paper_citations WHERE paper_id = ? ORDER BY id').all(p.id);
        const base = rows.filter((r) => r.at < from).pop() || rows[0];
        const gained = base ? p.citation_count - base.count : 0;
        if (gained <= 0) continue;
        upcoming.push({ id: `papers:${p.slug}:citations-${p.citation_count}`, severity: 'info', text: `${p.title}: ${plural(gained, 'new citation')}, ${p.citation_count} in all`, ref: { domain: 'papers', id: p.slug } });
    }
    const s = db.prepare("SELECT COUNT(*) AS n, MAX(id) AS last FROM publication_suggestions WHERE status = 'pending'").get();
    if (s.n) attention.push({ id: `papers:suggestions-${s.last}`, severity: 'attention', count: s.n, text: `${plural(s.n, 'work')} on your ORCID ${s.n === 1 ? 'is' : 'are'} not in the hub: approve or dismiss on the Papers page` });
}

// Overleaf attention items, from the saved state only (no git): one per open conflict flag (id from the flag's OLDEST branch, so merging another
// branch into the flag keeps it) and one per paper whose automatic pull is paused. Files are named when 3 or fewer; never file text or error text.
function overleafItems(db, attention) {
    const ol = require('./papersOverleaf');
    const auto = require('./papersOverleafAuto');
    const rows = db.prepare("SELECT slug, title FROM papers WHERE overleaf IS NOT NULL ORDER BY slug").all();
    for (const r of rows) {
        if (!ol.rowProject(db, r.slug).id) continue;
        const ref = { domain: 'papers', id: r.slug };
        for (const flag of ol.conflictsOf(db, r.slug)) {
            const branches = [...(Array.isArray(flag.branches) ? flag.branches : []), flag.branch].filter((b) => typeof b === 'string' && b).sort();
            if (!branches.length) continue;
            const stable = branches[0].split('/').pop().replace(/[^A-Za-z0-9._-]/g, '');
            const files = Array.isArray(flag.files) ? flag.files.filter((f) => typeof f === 'string') : [];
            const n = files.length || 1;
            const named = files.length && files.length <= 3 ? `: ${files.join(', ')}` : '';
            attention.push({ id: `papers:${r.slug}:conflict-${stable}`, severity: 'attention', text: `Overleaf clash in ${r.title}: ${plural(n, 'file')} need${n === 1 ? 's' : ''} a decision${named}`, ref });
        }
        const stopped = ol.autoAlert(db, r.slug);
        if (stopped) {
            attention.push({ id: `papers:${r.slug}:autopush-failed`, severity: 'attention', text: `Auto publish to Overleaf stopped for ${r.title}: ${stopped}`, ref });
        }
        if (auto.info(db, r.slug).auto_paused) {
            attention.push({ id: `papers:${r.slug}:sync-paused`, severity: 'attention', text: `Automatic Overleaf pull is paused for ${r.title}`, ref });
        }
    }
}

// Agent tasks (services/agentTasks.js). Proposed tasks waiting for approval are one attention summary; blocked tasks
// and stale claims are attention per task; open unclaimed tasks are one info summary under `upcoming`. Text has the
// title (clipped to 80 characters) and the claimer's name only: never the brief, notes or results.
function agentTasks(db, { now } = {}) {
    const svc = require('./agentTasks');
    const clock = now ? new Date(now) : new Date();
    const clip = (s) => (s.length > 80 ? `${s.slice(0, 79)}…` : s);
    const count = (status) => db.prepare('SELECT COUNT(*) AS n FROM agent_tasks WHERE status = ?').get(status).n;
    const attention = [];
    const upcoming = [];

    const proposed = count('proposed');
    if (proposed) attention.push({ id: 'agent_tasks:proposed', severity: 'attention', count: proposed, text: `${plural(proposed, 'agent task')} waiting for your approval` });

    for (const t of svc.list(db, { status: 'blocked', limit: 200 }, { now: clock })) {
        attention.push({ id: `agent_tasks:${t.id}:blocked`, severity: 'attention', text: `Blocked: ${clip(t.title)}` });
    }
    for (const t of svc.list(db, { stale: true, limit: 200 }, { now: clock })) {
        attention.push({
            id: `agent_tasks:${t.id}:stale:${t.claimed_at}`,
            severity: 'attention',
            text: `Stale claim: ${clip(t.title)} (claimed by ${t.claimed_by})`,
        });
    }

    const open = count('open');
    if (open) upcoming.push({ id: 'agent_tasks:open', severity: 'info', text: `${plural(open, 'open agent task')} unclaimed` });

    return { attention, upcoming };
}

// Wardrobe suggestions waiting for the owner: one attention summary with the count (the nav badge shows it).
function wardrobe(db) {
    const n = require('./wardrobeProposals').pendingCount(db);
    const attention = n ? [{ id: 'wardrobe:proposals', severity: 'attention', count: n, text: `${plural(n, 'wardrobe suggestion')} waiting for your approval` }] : [];
    return { attention, upcoming: [] };
}

// Vehicles: suggestions waiting for the owner, and service that is due within 500 miles or 30 days (attention once
// overdue). Only the car's name and the kind of work are said.
function vehicles(db, { now } = {}) {
    const service = require('./vehicles');
    const attention = [];
    const upcoming = [];
    const n = require('./vehicleProposals').pendingCount(db);
    if (n) attention.push({ id: 'vehicles:proposals', severity: 'attention', count: n, text: `${plural(n, 'vehicle suggestion')} waiting for your approval` });
    for (const v of service.listVehicles(db)) {
        for (const d of service.upcoming(db, v.id, { now })) {
            const miles = d.miles_left != null && d.miles_left <= 500;
            const days = d.days_left != null && d.days_left <= 30;
            if (!miles && !days) continue;
            const overdue = (d.miles_left != null && d.miles_left < 0) || (d.days_left != null && d.days_left < 0);
            const when = [miles ? (d.miles_left < 0 ? `${-d.miles_left} miles overdue` : `in ${d.miles_left} miles`) : null,
                days ? (d.days_left < 0 ? `${-d.days_left} days overdue` : `in ${d.days_left} days`) : null].filter(Boolean).join(', ');
            (overdue ? attention : upcoming).push({ id: `vehicles:${d.service_id}`, severity: overdue ? 'attention' : 'info', text: `${v.name}: ${d.category} due ${when}` });
        }
    }
    return { attention, upcoming };
}

// Location points that should have come (services/locationQuiet.js). The ids are fixed: a webhook fires again only after a case was over.
function lifelog(db, { now }) {
    const quiet = require('./locationQuiet').check(db, now.getTime());
    const attention = [];
    if (quiet.overland) attention.push({ id: 'lifelog:quiet:overland', severity: 'attention', text: 'You moved, but Overland sent nothing. Open Overland and press Send Now' });
    if (quiet.all) attention.push({ id: 'lifelog:quiet:all', severity: 'attention', text: `No location points for ${plural(quiet.all.hours, 'hour')} or more. Open Overland and press Send Now, and check Home Assistant` });
    return { attention, upcoming: [] };
}

module.exports = { lifelog, vehicles, wardrobe, flights, places, digests, deadlines, trips, entities, machines, projects, papers, agentTasks };
