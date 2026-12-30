// What agents say about their own work between two calls to the hub: the kind of work and the project folder (POST /hub/signals).
//
// KEPT     in memory for an hour, for the live screens; a restart clears it. The same steps, as cleaned here, are kept in the database by
//          services/signalStore.js. Nothing goes to the activity log.
// PRESENCE { kind: 'presence', ago, folder }: Atit wrote to the agent, when and in which project. Only for signalStore.js; no live screen shows it.
// FOLDERS  a folder counts only when it lies in a location of a project on the sending machine (projects.locations, services/machines.js).
//          Then the project and the first INSIDE_MAX folders inside it are kept. Any other path is dropped here and only the kind stays:
//          no path that the hub does not already know is stored, returned or logged.
// ENDS     an end joins the start with the same id from the same token. A start without an end counts as over after OPEN_MS (SHORT_MS for the
//          kinds that never take long), of unknown length. An end without a start (the hub restarted in between) is kept as something that just happened, also of unknown length.
// HELPERS  a step of a helper (`sub`) may carry `by`, a mark that tells the helpers of one agent apart. Anything else than BY is dropped and the helper has
//          no mark; all without one count as one. The mark never leaves the hub: only steps() gives it, to services/liveFeed.js, which makes ids of its own.
// PRIVACY  forScreen follows services/liveFeed.js: a project and a folder are names, so they need `titles`; an agent that is switched off
//          for the live screens is left out.
const machines = require('./machines');
const screens = require('./liveScreens');
const store = require('./signalStore');

const KINDS = new Set(['editing', 'reading', 'testing', 'running', 'scripting', 'searching', 'browsing', 'looking', 'drawing', 'saving', 'building', 'deploying']);
const KEEP_MS = 60 * 60 * 1000;
const OPEN_MS = 15 * 60 * 1000;
// Only these take long. Any other step that is still open after SHORT_MS has lost its end
const LONG = new Set(['testing', 'building', 'running', 'drawing', 'deploying']);
const SHORT_MS = 2 * 60 * 1000;
const openMs = (kind) => (LONG.has(kind) ? OPEN_MS : SHORT_MS);
const ENTRIES_MAX = 600;
const AGENTS_MAX = 50;
const EVENTS_MAX = 40;
const INSIDE_MAX = 3;
const PATH_MAX = 1000;
const BY = /^[a-z0-9]{1,16}$/;

const work = new Map(); // agent -> Map(token id + event id -> entry)
// The folders somebody worked in, longer than the steps are kept, for the lines of a live screen: agent, project and folder -> when. Only in memory:
// after a restart a folder comes back when it is used. The one used last is at the end.
const FOLDERS_MAX = 300;
const HALF_MS = 30 * 60 * 1000;
const folders = new Map();
function remember(agent, e) {
    if (!e.project) return;
    const key = JSON.stringify([agent, e.project.slug, e.folder || '']);
    const f = folders.get(key) || { agent, first: lastSign(e), last: 0, halves: new Set() };
    folders.delete(key);
    for (const at of [e.start, e.end]) if (at) { f.first = Math.min(f.first, at); f.last = Math.max(f.last, at); f.halves.add(Math.floor(at / HALF_MS)); }
    if (f.halves.size > 24) f.halves = new Set([...f.halves].sort((a, b) => b - a).slice(0, 24));
    folders.set(key, Object.assign(f, { project: e.project, folder: e.folder }));
    if (folders.size > FOLDERS_MAX) folders.delete(folders.keys().next().value);
}
const trail = () => [...folders.values()];

// How far an agent is with a list of steps it keeps for itself (OpenClaw's progress card): two numbers, never the words. It has a list for each
// of its chats, told apart by a mark like the helpers'. A finished or cleared list is kept but not given, so
// that an older signal that comes late does not bring it back; neither is one that did not change for CARD_MS.
const CARD_MS = 60 * 60 * 1000;
const CARDS_MAX = 20;
const STEPS_MAX = 50;
const cards = new Map(); // agent -> Map(mark -> { done, total, at })
function recordCard(agent, ev, at) {
    const count = (n) => Number.isInteger(n) && n >= 0 && n <= STEPS_MAX;
    if (!count(ev.done) || !count(ev.total) || ev.done > ev.total || typeof ev.by !== 'string' || !BY.test(ev.by)) return;
    const own = cards.get(agent) || new Map();
    if ((own.get(ev.by) || { at: 0 }).at > at) return; // an older one that came late
    own.delete(ev.by);
    own.set(ev.by, { done: ev.done, total: ev.total, at });
    if (own.size > CARDS_MAX) own.delete(own.keys().next().value);
    cards.delete(agent); // the one heard of last is at the end
    cards.set(agent, own);
    if (cards.size > AGENTS_MAX) cards.delete(cards.keys().next().value);
}
// The list that changed last, or null
function progress(agent, at = Date.now()) {
    const last = [...(cards.get(agent) || new Map()).values()].filter((c) => c.done < c.total && at - c.at <= CARD_MS).sort((a, b) => b.at - a.at)[0];
    return last ? { done: last.done, total: last.total } : null;
}
let changes = 0; // counts what was recorded, so that a live screen knows when to look again
let newest = 0; // entries are numbered from the clock on: a screen that stays open over a restart still sees the numbers grow

const lc = (s) => String(s == null ? '' : s).toLowerCase();
// Control, invisible and direction characters
const clean = (s) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');

// An absolute path as its folder names, or null. Anything with ".." is refused: it could point outside the folder it starts with.
function segments(path) {
    if (typeof path !== 'string' || path.length > PATH_MAX) return null;
    let p = clean(path).trim();
    if (/^[a-z]:[\\/]/i.test(p)) p = `/${p[0].toUpperCase()}${p.slice(1).replace(/\\/g, '/')}`;
    if (!p.startsWith('/')) return null;
    const parts = p.split('/').filter((s) => s && s !== '.');
    return parts.some((s) => s.trim() === '..') ? null : parts;
}

// The project folders of the machine that goes by this name or alias, the deepest first.
function rootsOf(db, machine) {
    const all = db.prepare("SELECT id, name, aliases FROM machines WHERE kind = 'device'").all();
    const n = lc(clean(machine).trim());
    const named = all.filter((m) => lc(m.name) === n);
    const hits = named.length ? named : all.filter((m) => { try { return JSON.parse(m.aliases).some((a) => lc(a) === n); } catch (e) { return false; } });
    if (hits.length !== 1) return []; // unknown, or an alias of two machines
    return (machines.hostIndex(db).get(hits[0].id) || [])
        .flatMap((p) => p.locations.map((l) => ({ project: { slug: p.slug, title: p.title }, parts: segments(l.path) })))
        .filter((r) => r.parts && r.parts.length) // "/" would make every path a known one
        .sort((a, b) => b.parts.length - a.parts.length);
}

function place(roots, folder) {
    const parts = segments(folder);
    const root = parts && roots.find((r) => r.parts.length <= parts.length && r.parts.every((s, i) => s === parts[i]));
    return root ? { project: root.project, folder: parts.slice(root.parts.length, root.parts.length + INSIDE_MAX).join('/') || null } : { project: null, folder: null };
}

const lastSign = (e) => e.end || e.start;
function prune(now) {
    for (const [agent, entries] of work) {
        for (const [id, e] of entries) if (now - lastSign(e) > KEEP_MS) entries.delete(id);
        if (entries.size > ENTRIES_MAX) for (const [id] of [...entries].sort((a, b) => lastSign(a[1]) - lastSign(b[1])).slice(0, entries.size - ENTRIES_MAX)) entries.delete(id);
        if (!entries.size) work.delete(agent);
    }
    if (work.size > AGENTS_MAX) {
        const newest = (entries) => Math.max(...[...entries.values()].map(lastSign));
        for (const [agent] of [...work].sort((a, b) => newest(a[1]) - newest(b[1])).slice(0, work.size - AGENTS_MAX)) work.delete(agent);
    }
}

const isBody = (b) => Boolean(b) && typeof b.machine === 'string' && b.machine.trim() !== '' && b.machine.length <= 120 && Array.isArray(b.events) && b.events.length >= 1 && b.events.length <= EVENTS_MAX;

// key: { id, agent } from services/signalKeys.js. False when the body is not one of ours; a wrong event in it is only skipped.
function record(db, key, body, now = Date.now()) {
    if (!isBody(body)) return false;
    const entries = work.get(key.agent) || new Map();
    let roots = null; // looked up once, and only when an event names a folder
    for (const ev of body.events) {
        if (!ev || typeof ev !== 'object' || typeof ev.ago !== 'number' || !(ev.ago >= 0 && ev.ago <= KEEP_MS)) continue;
        if (ev.kind === 'presence') {
            if (ev.folder && !roots) roots = rootsOf(db, body.machine);
            store.presence(key.agent, place(roots || [], ev.folder).project, now - Math.round(ev.ago));
            continue;
        }
        if (typeof ev.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(ev.id) || (ev.state !== 'start' && ev.state !== 'end')) continue;
        const id = `${key.id} ${ev.id}`;
        const at = now - Math.round(ev.ago);
        if (ev.kind === 'steps') { recordCard(key.agent, ev, at); continue; }
        const known = entries.get(id);
        if (known) {
            if (ev.state === 'end' && !known.end) known.end = Math.max(at, known.start);
            else if (ev.state === 'start' && !known.start) { // the two arrived the wrong way round
                known.start = Math.min(at, known.end);
                if (!known.project && ev.folder) Object.assign(known, place(roots || (roots = rootsOf(db, body.machine)), ev.folder));
            }
            remember(key.agent, known);
            store.step(key.agent, id, known);
            continue;
        }
        if (!KINDS.has(ev.kind)) continue;
        if (ev.folder && !roots) roots = rootsOf(db, body.machine);
        newest = Math.max(newest + 1, now);
        entries.set(id, { n: newest, kind: ev.kind, sub: ev.sub === true, by: ev.sub === true && typeof ev.by === 'string' && BY.test(ev.by) ? ev.by : null, ...place(roots || [], ev.folder), start: ev.state === 'start' ? at : null, end: ev.state === 'end' ? at : null });
        remember(key.agent, entries.get(id));
        store.step(key.agent, id, entries.get(id));
    }
    if (entries.size) work.set(key.agent, entries);
    changes += 1;
    prune(now);
    return true;
}

function shape(e, now) {
    return { n: e.n, kind: e.kind, project: e.project, folder: e.folder, sub: e.sub, at: e.start || e.end, ms: e.start && e.end ? e.end - e.start : null, running: !e.end && now - e.start < openMs(e.kind) };
}

// The entries of one agent, newest first, with the mark of the helper: for services/liveFeed.js only.
function steps(agent, at = Date.now()) {
    prune(at);
    return [...(work.get(agent) || new Map()).values()].map((e) => ({ ...shape(e, at), by: e.by })).sort((a, b) => b.at - a.at);
}
// The same without the marks.
const recent = (agent, at = Date.now(), limit = ENTRIES_MAX) => steps(agent, at).slice(0, limit).map(({ by, ...e }) => e);
// What it is doing at the moment: the last thing it began that has not ended, or null.
const now = (agent, at = Date.now()) => recent(agent, at).find((e) => e.running) || null;

function agents(at = Date.now()) {
    prune(at);
    return [...work.keys()].sort();
}

// For a live screen, with everything it may not show already gone.
function forScreen(db, screen, at = Date.now()) {
    const known = new Map(screens.agents(db).map((a) => [a.key, a]));
    const may = (e) => e && (screen.titles ? e : { ...e, project: null, folder: null });
    return agents(at).filter((key) => !known.has(key) || known.get(key).shown)
        .map((key) => ({ key, name: known.has(key) ? known.get(key).name : screens.plain(key), now: may(now(key, at)), recent: recent(key, at).map(may) }));
}

const reset = () => { work.clear(); folders.clear(); cards.clear(); changes += 1; };

module.exports = { record, recent, steps, progress, trail, rev: () => changes, now, agents, forScreen, reset, KINDS, KEEP_MS, OPEN_MS, ENTRIES_MAX, AGENTS_MAX, EVENTS_MAX };
