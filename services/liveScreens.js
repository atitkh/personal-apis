// Live screens: view-only links for a display that stays on (routes/live). A link is a random token, kept hashed; it opens the live view and
// nothing else, unless its screen may approve waiting tasks (services/liveApprove.js). It expires on its date, and switching a screen off deletes its row, which ends the link at once.
const crypto = require('crypto');
const { HubError } = require('./errors');

const PREFIX = 'live_';
const DAYS_MAX = 366;
const SCREENS_MAX = 20;
const SEEN_EVERY_MS = 60 * 1000;
const COLOURS = 6;
const PIN_TRIES = 5;
const FLAGS = { titles: 'show_titles', notes: 'show_notes', personal: 'show_personal', approve: 'can_approve' };
// The views a screen may show now. transit is not one yet: its task adds it. A view listed in VIEW_TITLES needs titles on the screen.
const VIEWS = ['tiles', 'map'];
const VIEW_TITLES = new Set();
const viewsOf = (r) => VIEWS.filter((v) => r.show_titles === 1 || !VIEW_TITLES.has(v));
function viewOf(v, titles) {
    if (!VIEWS.includes(v)) throw bad('view', 'The view is tiles or map.');
    if (VIEW_TITLES.has(v) && !titles) throw bad('view', `The ${v} view needs titles on this screen.`);
    return v;
}

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const bad = (field, message) => Object.assign(new HubError(400, 'bad_request', message), { field });
const shape = (r) => ({ id: r.id, name: r.name, view: r.view, views: viewsOf(r), titles: r.show_titles === 1, notes: r.show_notes === 1, personal: r.show_personal === 1,
    // Nobody can approve what they cannot read
    approve: r.can_approve === 1 && r.show_titles === 1, pin: Boolean(r.pin_hash), locked: Boolean(r.pin_hash) && r.pin_fails >= PIN_TRIES, created_at: r.created_at, expires_at: r.expires_at, last_seen_at: r.last_seen_at });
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

// The PIN: 4 numbers, or null for none
const scrypt = (pin, salt) => crypto.scryptSync(pin, salt, 32);
function pinHash(v) {
    if (v === null) return null;
    if (typeof v !== 'string' || !/^\d{4}$/.test(v)) throw bad('pin', 'A PIN is 4 numbers.');
    const salt = crypto.randomBytes(16).toString('hex');
    return `${salt}:${scrypt(v, salt).toString('hex')}`;
}
// Tries a PIN. A wrong one counts, a right one starts the count again; once locked, no PIN is right.
function tryPin(db, id, pin) {
    // Counted before it is looked at, in one step with the limit, so that tries sent at the same time all count
    const counted = db.prepare('UPDATE live_screens SET pin_fails = pin_fails + 1 WHERE id = ? AND pin_fails < ?').run(id, PIN_TRIES).changes;
    const r = need(db, id);
    if (!counted) return { ok: false, left: 0 };
    const [salt, want] = String(r.pin_hash || '').split(':');
    const ok = Boolean(want) && typeof pin === 'string' && /^\d{4}$/.test(pin) && crypto.timingSafeEqual(scrypt(pin, salt), Buffer.from(want, 'hex'));
    if (ok) db.prepare('UPDATE live_screens SET pin_fails = 0 WHERE id = ?').run(r.id);
    return { ok, left: ok ? PIN_TRIES : Math.max(0, PIN_TRIES - r.pin_fails) };
}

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
    const on = { titles: true, notes: true, personal: false, approve: false };
    const pin = pinHash(input.pin === undefined ? null : input.pin);
    for (const k of Object.keys(FLAGS)) if (input[k] !== undefined) on[k] = flag(input[k], k) === 1;
    if (!on.titles) on.approve = false;
    const view = input.view === undefined ? 'tiles' : viewOf(input.view, on.titles);
    if (db.prepare('SELECT COUNT(*) AS n FROM live_screens').get().n >= SCREENS_MAX) throw new HubError(409, 'too_many', `There are ${SCREENS_MAX} screens already. Switch one off first.`);
    const token = PREFIX + crypto.randomBytes(24).toString('base64url');
    const now = new Date();
    const id = Number(db.prepare('INSERT INTO live_screens (name, token_hash, show_titles, show_notes, show_personal, can_approve, pin_hash, created_at, expires_at, view) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(name, hash(token), +on.titles, +on.notes, +on.personal, +on.approve, pin, now.toISOString(), days === null ? null : new Date(now.getTime() + days * 86400000).toISOString(), view).lastInsertRowid);
    return { ...shape(need(db, id)), token };
}

function update(db, id, input = {}) {
    const r = need(db, id);
    const set = {};
    if (input.name !== undefined) set.name = cleanName(input.name);
    for (const [k, column] of Object.entries(FLAGS)) if (input[k] !== undefined) set[column] = flag(input[k], k);
    // Titles off takes approving away for good: it must not come back by itself with the titles
    if (set.show_titles === 0) set.can_approve = 0;
    if (set.show_titles === 0 && VIEW_TITLES.has(r.view)) set.view = 'tiles';
    if (input.view !== undefined) set.view = viewOf(input.view, (set.show_titles ?? r.show_titles) === 1);
    if (input.pin !== undefined) { set.pin_hash = pinHash(input.pin); set.pin_fails = 0; }
    if (input.unlock !== undefined && flag(input.unlock, 'unlock')) set.pin_fails = 0;
    const columns = Object.keys(set);
    if (columns.length) db.prepare(`UPDATE live_screens SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(set), r.id);
    return shape(need(db, id));
}

// A screen saves its own view (POST /live/view): nothing else of it changes
function setView(db, id, v) {
    const r = need(db, id);
    const view = viewOf(v, r.show_titles === 1);
    db.prepare('UPDATE live_screens SET view = ? WHERE id = ?').run(view, r.id);
    return { view };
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
const agents = (db) => db.prepare('SELECT * FROM live_agents ORDER BY rowid').all().map((r) => ({ key: r.key_name, name: r.label || plain(r.key_name), label: r.label, colour: r.colour, shown: r.shown === 1, may_show: r.may_show === 1 }));

// Known agents by key name; one seen for the first time gets the colour used least.
function agentsFor(db, keys) {
    const known = new Map(agents(db).map((a) => [a.key, a]));
    for (const key of keys) {
        if (known.has(key)) continue;
        const used = Array.from({ length: COLOURS }, (_, i) => [...known.values()].filter((a) => a.colour === i).length);
        const colour = used.indexOf(Math.min(...used));
        db.prepare('INSERT OR IGNORE INTO live_agents (key_name, colour) VALUES (?, ?)').run(key, colour);
        known.set(key, { key, name: plain(key), label: null, colour, shown: true, may_show: false });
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
    const may = input.may_show === undefined ? +old.may_show : flag(input.may_show, 'may_show');
    db.prepare('UPDATE live_agents SET label = ?, shown = ?, may_show = ? WHERE key_name = ?').run(label, shown, may, old.key);
    return agents(db).find((a) => a.key === old.key);
}

module.exports = { list, create, update, remove, resolve, setView, VIEWS, tryPin, agents, agentsFor, setAgent, plain, COLOURS };
