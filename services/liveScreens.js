// Live screens: view-only links for a display that stays on (routes/live). A link is a random token, kept hashed; it opens the live view and
// nothing else. It expires on its date, and switching a screen off deletes its row, which ends the link at once.
const crypto = require('crypto');
const { HubError } = require('./errors');

const PREFIX = 'live_';
const DAYS_MAX = 366;
const SCREENS_MAX = 20;
const SEEN_EVERY_MS = 60 * 1000;
const COLOURS = 6;
const FLAGS = { titles: 'show_titles', notes: 'show_notes', personal: 'show_personal' };

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const bad = (field, message) => Object.assign(new HubError(400, 'bad_request', message), { field });
const shape = (r) => ({ id: r.id, name: r.name, titles: r.show_titles === 1, notes: r.show_notes === 1, personal: r.show_personal === 1, created_at: r.created_at, expires_at: r.expires_at, last_seen_at: r.last_seen_at });
const expired = (r, now) => Boolean(r.expires_at) && Date.parse(r.expires_at) <= now;

function cleanName(v) {
    const name = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!name || name.length > 60) throw bad('name', 'Give the screen a name of at most 60 characters.');
    return name;
}
const flag = (v, name) => {
    if (typeof v !== 'boolean') throw bad(name, `${name} must be true or false.`);
    return v ? 1 : 0;
};

const list = (db) => db.prepare('SELECT * FROM live_screens ORDER BY id').all().map(shape);
function need(db, id) {
    const r = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM live_screens WHERE id = ?').get(Number(id));
    if (!r) throw new HubError(404, 'not_found', 'There is no such screen.');
    return r;
}

// The token is given once, here. days: null for no end.
function create(db, input = {}) {
    const name = cleanName(input.name);
    const days = input.days == null ? null : Number(input.days);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > DAYS_MAX)) throw bad('days', `The link can last 1 to ${DAYS_MAX} days, or have no end.`);
    const on = { titles: true, notes: true, personal: false };
    for (const k of Object.keys(FLAGS)) if (input[k] !== undefined) on[k] = flag(input[k], k) === 1;
    if (db.prepare('SELECT COUNT(*) AS n FROM live_screens').get().n >= SCREENS_MAX) throw new HubError(409, 'too_many', `There are ${SCREENS_MAX} screens already. Switch one off first.`);
    const token = PREFIX + crypto.randomBytes(24).toString('base64url');
    const now = new Date();
    const id = Number(db.prepare('INSERT INTO live_screens (name, token_hash, show_titles, show_notes, show_personal, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(name, hash(token), +on.titles, +on.notes, +on.personal, now.toISOString(), days === null ? null : new Date(now.getTime() + days * 86400000).toISOString()).lastInsertRowid);
    return { ...shape(need(db, id)), token };
}

function update(db, id, input = {}) {
    const r = need(db, id);
    const set = {};
    if (input.name !== undefined) set.name = cleanName(input.name);
    for (const [k, column] of Object.entries(FLAGS)) if (input[k] !== undefined) set[column] = flag(input[k], k);
    const columns = Object.keys(set);
    if (columns.length) db.prepare(`UPDATE live_screens SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(set), r.id);
    return shape(need(db, id));
}

function remove(db, id) {
    const r = need(db, id);
    db.prepare('DELETE FROM live_screens WHERE id = ?').run(r.id);
    return { id: r.id, name: r.name };
}

// The screen a token opens, or null.
function resolve(db, token, now = Date.now()) {
    if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 80) return null;
    const r = db.prepare('SELECT * FROM live_screens WHERE token_hash = ?').get(hash(token));
    if (!r || expired(r, now)) return null;
    if (!r.last_seen_at || now - Date.parse(r.last_seen_at) > SEEN_EVERY_MS) db.prepare('UPDATE live_screens SET last_seen_at = ? WHERE id = ?').run(new Date(now).toISOString(), r.id);
    return shape(r);
}

/* ---------- agents: names and colours ---------- */

// "oauth: Claude" is Claude; a key named with words and hyphens reads as words.
const plain = (key) => { const s = String(key).replace(/^oauth:\s*/i, '').replace(/[-_]+/g, ' ').trim() || 'Agent'; return s.charAt(0).toUpperCase() + s.slice(1); };
const agents = (db) => db.prepare('SELECT * FROM live_agents ORDER BY rowid').all().map((r) => ({ key: r.key_name, name: r.label || plain(r.key_name), label: r.label, colour: r.colour, shown: r.shown === 1 }));

// Known agents by key name; one seen for the first time gets the colour used least.
function agentsFor(db, keys) {
    const known = new Map(agents(db).map((a) => [a.key, a]));
    for (const key of keys) {
        if (known.has(key)) continue;
        const used = Array.from({ length: COLOURS }, (_, i) => [...known.values()].filter((a) => a.colour === i).length);
        const colour = used.indexOf(Math.min(...used));
        db.prepare('INSERT OR IGNORE INTO live_agents (key_name, colour) VALUES (?, ?)').run(key, colour);
        known.set(key, { key, name: plain(key), label: null, colour, shown: true });
    }
    return known;
}

// Its name (empty: the one made from its key) and whether the screens show what it does
function setAgent(db, key, input = {}) {
    const old = agents(db).find((a) => a.key === String(key));
    if (!old) throw new HubError(404, 'not_found', 'There is no such agent.');
    const label = input.label === undefined ? old.label : String(input.label == null ? '' : input.label).replace(/\s+/g, ' ').trim() || null;
    if (label && label.length > 24) throw bad('label', 'A name has at most 24 characters.');
    const shown = input.shown === undefined ? +old.shown : flag(input.shown, 'shown');
    db.prepare('UPDATE live_agents SET label = ?, shown = ? WHERE key_name = ?').run(label, shown, old.key);
    return agents(db).find((a) => a.key === old.key);
}

module.exports = { list, create, update, remove, resolve, agents, agentsFor, setAgent, plain, COLOURS };
