// Connections to other apps that bring data in (migration 077): the types there are, their settings, and the runner that keeps the ones that are on
// going. For the admin only: no key and no MCP action reads or changes them. An app's tools for agents are connectors (services/connectors.js).
//
// A TYPE (homeAssistant.js) is { title, source, live, settings, roles, itemRe, discover, test, start }.
//   discover({ address, token }) what the app offers, with names and a suggested role, never a value
//   start(ctx)                   follows the app: { ended, stop }. The runner starts it again, later each time, when `ended` rejects.
//   ctx                          address, token, feeds; state() -> { readUntil, notBefore }; points(list) and health({ hours, days }) store;
//                                connected(); handled(until, [{ item, at }]) after a look at everything up to `until`
// What is on is chosen per feed. A connection without one that is on does not connect.
//
// A type that is read on a schedule (calendar.js) has every: { default, min, max } seconds and no feeds, roles or discover, and may be there several
// times. Its address is the secret: secret(input) makes { token, address } of the link, with only the host as the address. Its ctx has token, every,
// zone(), memory (kept between tries, gone after a change), file(events, found) and connected(); counted(db, id, since) gives { days, last }.
//
// SECRET: the token is one encrypted hub_settings row per connection (secretRow), write-only as with the connectors.
// `error` holds our own sentences only (HubError), so that no address, name or value of the other side gets into it.
const { HubError } = require('../errors');
const { text, toId } = require('../lib/validate');
const secrets = require('../secretRow');
const locations = require('../locations');
const health = require('../health');
const tz = require('../lib/tz');
const address = require('./address');
const calendarEpisodes = require('../calendarEpisodes');

const TYPES = { 'home-assistant': require('./homeAssistant'), calendar: require('./calendar') };
const RETRY_MS = 5000;
const RETRY_MAX_MS = 10 * 60 * 1000;
const STEADY_MS = 60 * 1000; // a connection that held this long starts again without a long wait
const SAME_CHECK_IN_MS = 5000;
const MAX_FEEDS = 200;
const DAY_MS = 86400000;
const BATCH = 1000;

const bad = (code, message, status = 400, field) => Object.assign(new HubError(status, code, message), field ? { extra: { field } } : {});
const rowName = (id) => `secret.connection.${id}`;
const stamp = () => new Date().toISOString();
const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());

function row(db, id) {
    const r = toId(id) && db.prepare('SELECT * FROM connections WHERE id = ?').get(toId(id));
    if (!r) throw bad('not_found', 'There is no such connection.', 404);
    return r;
}
const feedsOf = (db, id) => db.prepare('SELECT * FROM connection_feeds WHERE connection_id = ? ORDER BY id').all(id);
const keyOf = (db, source) => ({ source, paused: Boolean(db.prepare('SELECT paused FROM location_source_keys WHERE source = ? AND revoked_at IS NULL').get(source)?.paused) });

/* ---------- reading ---------- */

function lastDays(db, id, type, now = Date.now()) {
    const today = tz.todayIn(tz.hubTz(db, new Date(now)), new Date(now));
    const dates = [6, 5, 4, 3, 2, 1, 0].map((n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * DAY_MS).toISOString().slice(0, 10));
    const counts = type?.counted ? type.counted(db, id, dates[0]).days : new Map(db.prepare('SELECT date, count FROM connection_days WHERE connection_id = ? AND date >= ?').all(id, dates[0]).map((r) => [r.date, r.count]));
    return dates.map((date) => ({ date, count: counts.get(date) || 0 }));
}

function shape(db, r) {
    const type = TYPES[r.type];
    const feeds = feedsOf(db, r.id);
    return {
        id: r.id, type: r.type, title: r.title, address: r.address, has_token: secrets.read(db, rowName(r.id)) !== null,
        paused: r.paused === 1, source_paused: type?.source ? keyOf(db, type.source).paused : false, live: r.every_seconds === null, every_seconds: r.every_seconds,
        status: r.paused ? 'paused' : r.status, error: r.paused ? null : r.error,
        last_connected_at: r.last_connected_at, last_break_at: r.last_break_at, last_value_at: iso(type?.counted ? type.counted(db, r.id).last : feeds.reduce((max, f) => (f.last_value_at > max ? f.last_value_at : max), null)),
        feeds: feeds.map((f) => ({
            id: f.id, item: f.item, name: f.name, device: f.device, role: f.role, label: type?.roles[f.role]?.label ?? f.role, domain: f.domain,
            enabled: f.enabled === 1, every_seconds: f.every_seconds, last_value_at: iso(f.last_value_at),
        })),
        days: lastDays(db, r.id, type), created_at: r.created_at, updated_at: r.updated_at,
    };
}
const list = (db) => db.prepare('SELECT * FROM connections ORDER BY id').all().map((r) => shape(db, r));
const get = (db, id) => shape(db, row(db, id));
// What can be added, and what an item of it can be
const types = () => Object.entries(TYPES).map(([type, t]) => ({ type, title: t.title, live: t.live, settings: t.settings, several: Boolean(t.every), every: t.every || null, roles: Object.entries(t.roles).map(([role, { label, domain, many = false }]) => ({ role, label, domain, many })) }));

/* ---------- changing ---------- */

function cleanToken(v) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s || s.length > 2000 || /[^\x21-\x7e]/.test(s)) throw bad('bad_token', 'The token is one line without spaces.', 400, 'token');
    if (!secrets.canStore()) throw bad('no_secret_key', 'HUB_SECRET_KEY is not set on the hub, so a token cannot be saved.', 409);
    return s;
}
const cleanTitle = (v) => text((code, message) => bad(code, message, 400, 'title'), v, 'title', 80, { collapse: true });

function cleanEvery(type, v) {
    if (!type.every) throw bad('bad_every', 'This one follows changes as they come.', 400, 'every_seconds');
    if (!Number.isInteger(v) || v < type.every.min || v > type.every.max) throw bad('bad_every', `Between ${type.every.min / 60} minutes and ${type.every.max / 3600} hours.`, 400, 'every_seconds');
    return v;
}
// Where the link is the secret, one sent as the address would be stored readable
function noAddress(input) {
    if (input.address !== undefined) throw bad('bad_address', 'The link goes in `token`: it is stored as a secret.', 400, 'address');
}

async function create(db, input) {
    const type = Object.hasOwn(TYPES, String(input?.type)) ? TYPES[input.type] : null;
    if (!type) throw bad('bad_type', 'There is no such kind of connection.', 400, 'type');
    if (type.secret) noAddress(input);
    let token = cleanToken(input.token);
    const title = cleanTitle(input.title) || type.title;
    const every = input.every_seconds === undefined ? type.every?.default ?? null : cleanEvery(type, input.every_seconds);
    let where;
    if (type.secret) ({ token, address: where } = await type.secret(token));
    else where = await address.clean(input.address);
    const id = db.transaction(() => {
        // Both would write under one source name
        if (!type.every && db.prepare('SELECT 1 FROM connections WHERE type = ?').get(input.type)) throw bad('exists', `${type.title} is connected already.`, 409);
        const at = stamp();
        const made = Number(db.prepare('INSERT INTO connections (type, title, address, every_seconds, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(input.type, title, where, every, at, at).lastInsertRowid);
        secrets.write(db, rowName(made), token);
        return made;
    })();
    refresh(db, id);
    return get(db, id);
}

// Title, address, token or how often. A field that is not sent stays.
async function edit(db, id, input) {
    const r = row(db, id);
    const given = input || {};
    const title = given.title !== undefined ? cleanTitle(given.title) || r.title : r.title;
    const type = TYPES[r.type];
    if (type.secret) noAddress(given);
    let token = given.token !== undefined ? cleanToken(given.token) : null;
    const every = given.every_seconds !== undefined ? cleanEvery(type, given.every_seconds) : r.every_seconds;
    let where = r.address;
    if (type.secret) { if (token) ({ token, address: where } = await type.secret(token)); } else if (given.address !== undefined) where = await address.clean(given.address);
    db.transaction(() => {
        row(db, id); // looking up the name took a moment
        db.prepare('UPDATE connections SET title = ?, address = ?, every_seconds = ?, updated_at = ? WHERE id = ?').run(title, where, every, stamp(), r.id);
        if (token) secrets.write(db, rowName(r.id), token);
    })();
    if (token || where !== r.address || every !== r.every_seconds) refresh(db, r.id);
    return get(db, r.id);
}

// The whole list of what it brings in. A new choice reads all the app still keeps, once: what is there already is a duplicate.
function setFeeds(db, id, input) {
    const r = row(db, id);
    const type = TYPES[r.type];
    if (!Array.isArray(input) || input.length > MAX_FEEDS) throw bad('bad_feeds', `Send { feeds: [...] }, at most ${MAX_FEEDS}.`, 400, 'feeds');
    const seen = new Set();
    const used = new Set();
    const feeds = input.map((f) => {
        const role = f && Object.hasOwn(type.roles, String(f.role)) ? type.roles[f.role] : null;
        if (!role || typeof f.item !== 'string' || !type.itemRe.test(f.item)) throw bad('bad_feeds', 'Every entry needs an item of the app and what it is.', 400, 'feeds');
        if (f.domain !== undefined && f.domain !== role.domain) throw bad('bad_feeds', `${role.label} cannot go there.`, 400, 'feeds');
        const enabled = f.enabled !== false;
        if (seen.has(`${f.item} ${f.role}`) || (enabled && !role.many && used.has(f.role))) throw bad('bad_feeds', `${role.label} is chosen twice.`, 400, 'feeds');
        seen.add(`${f.item} ${f.role}`);
        if (enabled) used.add(f.role);
        const label = (v, name) => text((code, message) => bad(code, message, 400, 'feeds'), v, name, 160, { collapse: true }) || null;
        return { connection_id: r.id, item: f.item, role: f.role, domain: role.domain, enabled: enabled ? 1 : 0, name: label(f.name, 'name'), device: label(f.device, 'device') };
    });
    const on = (rows) => rows.filter((f) => f.enabled).map((f) => `${f.item} ${f.role}`).sort().join('\n');
    const changed = db.transaction(() => {
        const old = feedsOf(db, r.id);
        for (const f of old) if (!seen.has(`${f.item} ${f.role}`)) db.prepare('DELETE FROM connection_feeds WHERE id = ?').run(f.id);
        const put = db.prepare(`INSERT INTO connection_feeds (connection_id, item, name, device, role, domain, enabled) VALUES (@connection_id, @item, @name, @device, @role, @domain, @enabled)
            ON CONFLICT (connection_id, item, role) DO UPDATE SET name = COALESCE(excluded.name, name), device = COALESCE(excluded.device, device), enabled = excluded.enabled`);
        for (const f of feeds) put.run(f);
        if (on(old) === on(feeds)) return false;
        db.prepare('UPDATE connections SET read_until = NULL, updated_at = ? WHERE id = ?').run(stamp(), r.id);
        return true;
    })();
    if (changed) refresh(db, r.id);
    return get(db, r.id);
}

// What happens during a pause is not fetched afterwards.
function setPaused(db, id, paused) {
    const r = row(db, id);
    if (Boolean(r.paused) === paused) return get(db, r.id);
    db.prepare('UPDATE connections SET paused = ?, not_before = CASE WHEN ? THEN not_before ELSE ? END, updated_at = ? WHERE id = ?').run(paused ? 1 : 0, paused ? 1 : 0, Date.now(), stamp(), r.id);
    refresh(db, r.id);
    return get(db, r.id);
}

// What it brought in stays.
function remove(db, id) {
    const r = row(db, id);
    halt(r.id);
    db.transaction(() => {
        secrets.clear(db, rowName(r.id));
        for (const table of ['connection_feeds', 'connection_days']) db.prepare(`DELETE FROM ${table} WHERE connection_id = ?`).run(r.id);
        db.prepare('DELETE FROM connections WHERE id = ?').run(r.id);
    })();
    return { id: r.id, type: r.type };
}

function access(db, id) {
    const r = row(db, id);
    const token = secrets.read(db, rowName(r.id));
    if (!token) throw bad('no_token', 'There is no token that can be read. Save it again.', 409);
    return { type: TYPES[r.type], address: r.address, token };
}
const plain = (err) => (err instanceof HubError ? err : bad('failed', 'Something went wrong while asking the app.', 502));

async function discover(db, id) {
    const { type, ...where } = access(db, id);
    if (!type.discover) throw bad('nothing_to_choose', 'There is nothing to choose here: all of it is read.');
    try { return await type.discover(where); } catch (err) { throw plain(err); }
}

async function test(db, id) {
    const { type, ...where } = access(db, id);
    try { return { ok: true, error: null, ...await type.test({ ...where, zone: tz.hubTz(db, new Date()) }) }; } catch (err) { return { ok: false, error: plain(err).message }; }
}

// The same before anything is saved, for a type whose link is all there is to it
async function tryLink(db, input) {
    const type = Object.hasOwn(TYPES, String(input?.type)) ? TYPES[input.type] : null;
    if (!type?.secret) throw bad('bad_type', 'This kind can only be tested once it is saved.', 400, 'type');
    noAddress(input);
    const { token } = await type.secret(cleanToken(input.token));
    try { return { ok: true, error: null, ...await type.test({ token, zone: tz.hubTz(db, new Date()) }) }; } catch (err) { return { ok: false, error: plain(err).message }; }
}

/* ---------- running ---------- */

const running = new Map(); // id -> { handle, timer, fails, gone }
let getDb = null; // null: the runner is off (tests, before the hub has started)

function setStatus(id, status, error = null) {
    getDb?.().prepare('UPDATE connections SET status = ?, error = ? WHERE id = ?').run(status, error, id);
}

function contextOf(id, type, run, where) {
    const db = getDb();
    const { source } = type;
    // A paused token of the source stops what comes in this way too, and a pause leaves a gap here as well
    const store = (into, value) => {
        const key = keyOf(db, source);
        if (key.paused) db.prepare('UPDATE connections SET not_before = ? WHERE id = ?').run(Date.now(), id);
        return into.store(db, key, value);
    };
    // The other way in may have cut the same check-in at another moment: a point that only says "still here" is not worth a second one
    const near = db.prepare('SELECT 1 FROM location_points WHERE source = ? AND at BETWEEN ? AND ? AND at != ? LIMIT 1');
    const repeated = (p) => { const at = Date.parse(p.at); return p.still && Boolean(near.get(source, at - SAME_CHECK_IN_MS, at + SAME_CHECK_IN_MS, at)); };
    return {
        ...where,
        every: row(db, id).every_seconds,
        zone: () => tz.hubTz(db, new Date()),
        memory: run.memory,
        file: (events, found) => { const r = row(db, id); return calendarEpisodes.write(db, { id, title: r.title, notBefore: r.not_before ?? 0 }, events, found); },
        feeds: feedsOf(db, id).filter((f) => f.enabled),
        state: () => { const r = row(db, id); return { readUntil: r.read_until, notBefore: r.not_before ?? 0 }; },
        points: (points) => { for (let i = 0; i < points.length; i += BATCH) store(locations, points.slice(i, i + BATCH).filter((p) => !repeated(p))); },
        health: (values) => store(health, values),
        connected: () => {
            run.connectedAt = Date.now();
            db.prepare("UPDATE connections SET status = 'connected', error = NULL, last_connected_at = ? WHERE id = ?").run(stamp(), id);
        },
        handled: (until, seen) => db.transaction(() => {
            const r = row(db, id);
            const paused = keyOf(db, source).paused;
            if (r.read_until === null) db.prepare('DELETE FROM connection_days WHERE connection_id = ?').run(id); // all is read again: count it again
            const zone = tz.hubTz(db, new Date());
            const counts = new Map();
            const last = new Map();
            for (const { item, at } of seen) {
                if (paused || at > until || at <= (r.read_until ?? 0) || at < (r.not_before ?? 0)) continue;
                const date = tz.todayIn(zone, new Date(at));
                counts.set(date, (counts.get(date) || 0) + 1);
                last.set(item, Math.max(last.get(item) || 0, at));
            }
            for (const [date, n] of counts) db.prepare('INSERT INTO connection_days (connection_id, date, count) VALUES (?, ?, ?) ON CONFLICT (connection_id, date) DO UPDATE SET count = count + excluded.count').run(id, date, n);
            for (const [item, at] of last) db.prepare('UPDATE connection_feeds SET last_value_at = MAX(COALESCE(last_value_at, 0), ?) WHERE connection_id = ? AND item = ? AND enabled = 1').run(at, id, item);
            db.prepare('UPDATE connections SET read_until = MAX(COALESCE(read_until, 0), ?) WHERE id = ?').run(until, id);
        })(),
    };
}

function halt(id) {
    const run = running.get(id);
    if (!run) return;
    running.delete(id);
    run.gone = true;
    clearTimeout(run.timer);
    run.handle?.stop().catch(() => {});
}

// One try. What goes wrong ends here and is tried again later.
async function launch(id, run) {
    run.connectedAt = null;
    try {
        const db = getDb();
        const r = db.prepare('SELECT * FROM connections WHERE id = ?').get(id);
        if (!r || r.paused || !TYPES[r.type]) { running.delete(id); return; }
        if (!TYPES[r.type].every && !feedsOf(db, id).some((f) => f.enabled)) { running.delete(id); setStatus(id, 'empty'); return; }
        const { type, ...where } = access(db, id);
        if (!run.fails) setStatus(id, 'connecting');
        run.handle = type.start(contextOf(id, type, run, where));
        await run.handle.ended;
    } catch (err) {
        if (run.gone || !getDb) return;
        try {
            const known = err instanceof HubError;
            // The code or kind only: a message could hold an address
            if (!known) console.error('connections: failed', err?.code || err?.name || 'error');
            if (run.connectedAt) getDb().prepare('UPDATE connections SET last_break_at = ? WHERE id = ?').run(stamp(), id);
            if (run.connectedAt && Date.now() - run.connectedAt > STEADY_MS) run.fails = 0;
            const over = err?.final || err?.code === 'no_token'; // asking again changes nothing, and Home Assistant reports every refused token
            setStatus(id, over ? 'refused' : 'retrying', known ? err.message : 'Something went wrong while reading. It is tried again.');
            if (over) { running.delete(id); return; }
        } catch (e) { console.error('connections: status not saved', e?.code || e?.name || 'error'); }
        run.timer = setTimeout(() => launch(id, run), Math.min(module.exports.timing.retry * 2 ** run.fails, RETRY_MAX_MS));
        run.timer.unref();
        run.fails = Math.min(run.fails + 1, 20);
    }
}

// Starts a connection again with what is saved now, or stops it.
function refresh(db, id) {
    halt(id);
    if (!getDb) return;
    const run = { handle: null, timer: null, fails: 0, gone: false, connectedAt: null, memory: {} };
    running.set(id, run);
    launch(id, run);
}

function start(get_) {
    if (getDb) return;
    getDb = get_;
    try {
        for (const { id } of getDb().prepare('SELECT id FROM connections WHERE paused = 0 ORDER BY id').all()) refresh(getDb(), id);
    } catch (err) { console.error('connections: not started', err?.code || err?.name || 'error'); }
}

function stop() {
    for (const id of [...running.keys()]) halt(id);
    getDb = null;
}

// Every calendar that is not paused, also one that cannot be read at the moment: [{ every (ms), readAt, events }]
const calendars = (db) => db.prepare("SELECT id, every_seconds FROM connections WHERE type = 'calendar' AND paused = 0").all()
    .map((r) => ({ every: r.every_seconds * 1000, ...TYPES.calendar.reading(running.get(r.id)?.memory) }));

// The source its location points are stored under, if it brings any
const sourceOf = (type) => TYPES[type]?.source;

module.exports = { calendars, types, sourceOf, list, get, create, edit, setFeeds, setPaused, remove, discover, test, tryLink, start, stop, timing: { retry: RETRY_MS } };
