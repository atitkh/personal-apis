// Tokens for POST /hub/locations and /hub/locations/overland (routes/hub/locations.js), one per source. Not API keys on purpose, like the signal
// tokens (services/signalKeys.js): a loc_ token opens those two routes, can only write, and no API key or app token opens them, "*" included.
// Random (192 bits), so a plain SHA-256 is enough to store them. The token is given once, by create().
const crypto = require('crypto');
const { HubError } = require('./errors');

const PREFIX = 'loc_';
const SOURCE_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
const TOUCH_EVERY_MS = 60 * 1000; // do not write last_used_at on every call

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const shape = (r) => ({ id: r.id, source: r.source, key_prefix: r.key_prefix, paused: Boolean(r.paused), created_at: r.created_at, last_used_at: r.last_used_at, revoked_at: r.revoked_at });

function active(db, id) {
    const r = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM location_source_keys WHERE id = ? AND revoked_at IS NULL').get(Number(id));
    if (!r) throw new HubError(404, 'not_found', 'No active token with that id.');
    return r;
}

// A source has one active token. To change it: revoke the old one, then create. Its points stay, they go by the name.
function create(db, { source } = {}) {
    if (typeof source !== 'string' || !SOURCE_RE.test(source)) throw Object.assign(new HubError(400, 'bad_request', 'Name the source in small letters, digits and dashes, at most 30.'), { field: 'source' });
    if (db.prepare('SELECT 1 FROM location_source_keys WHERE source = ? AND revoked_at IS NULL').get(source)) throw new HubError(409, 'exists', 'This source has a token already. Revoke it first.');
    const token = PREFIX + crypto.randomBytes(24).toString('base64url');
    const id = Number(db.prepare('INSERT INTO location_source_keys (source, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?)')
        .run(source, hash(token), token.slice(0, 8), new Date().toISOString()).lastInsertRowid);
    return { ...shape(active(db, id)), token };
}

// Revoked ones stay in the list, marked.
const list = (db) => db.prepare('SELECT * FROM location_source_keys ORDER BY id').all().map(shape);

function setPaused(db, id, paused) {
    const r = active(db, id);
    db.prepare('UPDATE location_source_keys SET paused = ? WHERE id = ?').run(paused ? 1 : 0, r.id);
    return shape(active(db, id));
}

function revoke(db, id) {
    const r = active(db, id);
    db.prepare('UPDATE location_source_keys SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), r.id);
    return { id: r.id, source: r.source };
}

// { id, source, paused } for a live token, { ended: true } for a revoked one (it opens nothing, but it is no guess either), null for anything else.
function verify(db, token, now = Date.now()) {
    if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 80) return null;
    const r = db.prepare('SELECT id, source, paused, last_used_at, revoked_at FROM location_source_keys WHERE key_hash = ?').get(hash(token));
    if (!r) return null;
    if (r.revoked_at) return { ended: true };
    if (!r.last_used_at || now - Date.parse(r.last_used_at) > TOUCH_EVERY_MS) db.prepare('UPDATE location_source_keys SET last_used_at = ? WHERE id = ?').run(new Date(now).toISOString(), r.id);
    return { id: r.id, source: r.source, paused: Boolean(r.paused) };
}

module.exports = { create, list, setPaused, revoke, verify, PREFIX };
