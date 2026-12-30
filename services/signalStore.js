// Keeps the work signals (services/signals.js) in the database: work_signals and work_presence, migration 079. services/work.js reads them.
//
// CLEAN    only what services/signals.js accepted and cleaned gets here: a known project, a folder inside it, or neither.
// WRITING  collected in memory and written every FLUSH_MS in one transaction. A failure is logged by its code and tried again, TRIES times.
// TWICE    a step has one row: its end updates it. After a restart the row is found by `ref`, a hash of the token and the event id, for as
//          long as the memory would have known it.
// OPEN     what has no end after a restart, or after an hour, is closed with an unknown length (end_at = start_at, ms NULL). An end that
//          still comes fills it in.
// FORGET   lifelog.forget removes both for its range. A step that touches a forgotten range is not written again.
const crypto = require('crypto');
const settings = require('./settings');

const FLUSH_MS = 4000;
const DAY_MS = 24 * 3600000;
const JOIN_MS = 60 * 60 * 1000; // signals.js KEEP_MS
const TRIES = 3;
const WAITING_MAX = 5000;
const MINUTE = 60000;

let steps = new Map(); // ref -> { agent, e }: the entry of services/signals.js itself, so the last state is the one written
let messages = new Map(); // agent and minute -> { agent, at, slug }
let failed = 0;

const refOf = (id) => crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);
function add(map, key, value) {
    map.set(key, value);
    if (map.size > WAITING_MAX) map.delete(map.keys().next().value);
}
const step = (agent, id, e) => add(steps, refOf(id), { agent, e });
function presence(agent, project, at) {
    const key = `${Math.floor(at / MINUTE)} ${agent}`;
    const had = messages.get(key);
    add(messages, key, { agent, at: had ? Math.min(had.at, at) : at, slug: (had && had.slug) || (project && project.slug) || null });
}

function write(db) {
    const saved = [];
    db.transaction(() => {
        const ids = new Map();
        const projectId = (slug) => {
            if (!slug) return null;
            if (!ids.has(slug)) ids.set(slug, (db.prepare('SELECT id FROM projects WHERE slug = ?').get(slug) || { id: null }).id);
            return ids.get(slug);
        };
        const gone = db.prepare('SELECT 1 FROM location_forgotten WHERE from_at <= @hi AND to_at >= @lo LIMIT 1');
        const find = db.prepare('SELECT id, start_at, ms FROM work_signals WHERE ref = ? AND start_at >= ? ORDER BY id DESC LIMIT 1');
        const insert = db.prepare(`INSERT INTO work_signals (agent, kind, project_id, folder, start_at, end_at, ms, helper, ref)
            VALUES (@agent, @kind, @project, @folder, @start, @end, @ms, @helper, @ref)`);
        // A row that was forgotten in between is not there any more, and stays away
        const update = db.prepare(`UPDATE work_signals SET start_at = @start, end_at = @end, ms = @ms,
            folder = CASE WHEN project_id IS NULL THEN @folder ELSE folder END, project_id = COALESCE(project_id, @project) WHERE id = @id`);
        for (const [ref, { agent, e }] of steps) {
            const project = projectId(e.project && e.project.slug);
            const row = { project, folder: project ? e.folder : null, start: e.start || e.end, end: e.end, ms: e.start && e.end ? e.end - e.start : null };
            if (e.row) { update.run({ ...row, id: e.row }); continue; }
            const known = find.get(ref, row.start - JOIN_MS);
            if (known) {
                saved.push([e, known.id]);
                if (known.ms !== null || !e.end) continue; // complete, or its start once more
                const start = Math.min(known.start_at, row.start);
                update.run({ ...row, start, ms: e.end - start, id: known.id });
            } else if (!gone.get({ lo: row.start, hi: row.end || row.start })) {
                saved.push([e, insert.run({ ...row, agent, kind: e.kind, helper: e.sub ? 1 : 0, ref }).lastInsertRowid]);
            }
        }
        const wrote = db.prepare(`INSERT INTO work_presence (agent, project_id, at) VALUES (?, ?, ?)
            ON CONFLICT (agent, at / 60000) DO UPDATE SET project_id = COALESCE(project_id, excluded.project_id)`);
        for (const m of messages.values()) if (!gone.get({ lo: m.at, hi: m.at })) wrote.run(m.agent, projectId(m.slug), m.at);
    })();
    for (const [e, id] of saved) e.row = id; // only now: a transaction that failed left no rows
}

// Writes what was collected. True when nothing is left to write.
function flush(db) {
    if (!steps.size && !messages.size) return true;
    try {
        write(db);
    } catch (err) {
        console.error('work signals not saved:', err.code || err.name);
        failed += 1;
        if (failed < TRIES) return false;
    }
    failed = 0;
    steps = new Map();
    messages = new Map();
    return true;
}

const closeOpen = (db, before = Infinity) => db.prepare('UPDATE work_signals SET end_at = start_at WHERE end_at IS NULL AND start_at < ?').run(Math.min(before, Number.MAX_SAFE_INTEGER)).changes;

// Once a day: what lost its end, the refs nobody asks for any more, and what is older than signals.keep_days (0: kept for good).
function prune(db, now = Date.now()) {
    closeOpen(db, now - JOIN_MS);
    db.prepare('UPDATE work_signals SET ref = NULL WHERE ref IS NOT NULL AND start_at < ?').run(now - DAY_MS);
    const days = settings.get(db, 'signals.keep_days');
    if (!days) return 0;
    const before = now - days * DAY_MS;
    return db.prepare('DELETE FROM work_signals WHERE start_at < ?').run(before).changes + db.prepare('DELETE FROM work_presence WHERE at < ?').run(before).changes;
}

/* ---------- forget a time range (services/lifelog.js) ---------- */

// Every step that touches the range, like the visits and trips of services/locations.js
const INSIDE = { work_signals: 'start_at <= @hi AND COALESCE(end_at, start_at) >= @lo', work_presence: 'at >= @lo AND at <= @hi' };
const range = (from, to) => ({ lo: Date.parse(from), hi: Date.parse(to) });
function countRange(db, from, to) {
    const n = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${INSIDE[table]}`).get(range(from, to)).n;
    return { work_signals: n('work_signals'), work_presence: n('work_presence') };
}
function forgetRange(db, from, to) {
    for (const table of Object.keys(INSIDE)) db.prepare(`DELETE FROM ${table} WHERE ${INSIDE[table]}`).run(range(from, to));
}

function start(getDb) {
    const daily = () => { try { prune(getDb()); } catch (err) { console.error('work signals not pruned:', err.code || err.name); } };
    try { closeOpen(getDb()); } catch (err) { console.error('work signals not closed:', err.code || err.name); }
    daily();
    setInterval(() => { try { flush(getDb()); } catch (err) { console.error('work signals not saved:', err.code || err.name); } }, FLUSH_MS).unref();
    setInterval(daily, DAY_MS).unref();
}
const reset = () => { steps = new Map(); messages = new Map(); failed = 0; };

module.exports = { step, presence, flush, closeOpen, prune, countRange, forgetRange, start, reset };
